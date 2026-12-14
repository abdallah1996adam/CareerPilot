#!/usr/bin/env node
/**
 * hunter.mjs
 *
 * Small, dependency-free wrapper around the Hunter.io v2 API.
 *
 * Commands:
 *   node scripts/hunter.mjs domain --domain razorpay.com --out jobs/razorpay/hunter.json
 *   node scripts/hunter.mjs find --domain razorpay.com --first Rahul --last Sharma
 *   node scripts/hunter.mjs verify --email rahul.sharma@razorpay.com
 *
 * HUNTER_API_KEY is read from .env via process.loadEnvFile() and is never
 * printed. If the key is empty, the script prints {"enabled": false}.
 *
 * If --out already exists, the cached JSON is printed instead of calling the
 * API, which saves credits.
 */

import process from 'node:process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

function loadEnvironment() {
  const hadKey = Object.prototype.hasOwnProperty.call(process.env, 'HUNTER_API_KEY');
  const explicitKey = process.env.HUNTER_API_KEY;

  try {
    // process.loadEnvFile() is available in Node 20.12+ / 21.7+.
    process.loadEnvFile();
  } catch {
    // .env is optional.
  }

  // An explicit HUNTER_API_KEY= on the command line wins over .env. This is
  // what makes the disabled-path test possible.
  if (hadKey) process.env.HUNTER_API_KEY = explicitKey;
}

loadEnvironment();

const API_BASE = 'https://api.hunter.io/v2';
const KEY = process.env.HUNTER_API_KEY?.trim() || '';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function cleanString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message) {
  process.stderr.write(`hunter: ${message}\n`);
  process.exitCode = 1;
}

/** Remove the API key from anything that might be logged. */
function redact(value) {
  let text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (!text) return '';
  if (KEY) text = text.split(KEY).join('[redacted]');
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

// ---------------------------------------------------------------------------
// Hunter requests
// ---------------------------------------------------------------------------

function describeApiError(status, body) {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const first = errors[0] || {};
  const id = cleanString(first.id) || '';
  const detail = redact(first.details || first.message || first.description || '');

  const outOfCredits =
    /credit|quota|subscription|billing|payment|upgrade/i.test(id) ||
    /credit|quota|out of searches|limit reached|upgrade/i.test(detail) ||
    status === 402;

  if (outOfCredits) {
    return `Hunter credits exhausted (HTTP ${status})${detail ? `: ${detail}` : ''}`;
  }
  if (status === 401) {
    return `Hunter API key rejected (HTTP 401)${detail ? `: ${detail}` : ''}`;
  }
  if (status === 403) {
    return `Hunter request forbidden (HTTP 403)${detail ? `: ${detail}` : ''}`;
  }
  if (status === 429) {
    return `Hunter rate limit reached (HTTP 429)${detail ? `: ${detail}` : ''}`;
  }
  if (status === 404) {
    return `Hunter resource not found (HTTP 404)${detail ? `: ${detail}` : ''}`;
  }
  if (!errors.length && status >= 200 && status < 300) {
    return 'Hunter returned an unexpected response';
  }
  return `Hunter request failed (HTTP ${status})${detail ? `: ${detail}` : ''}`;
}

async function hunterGet(pathname, params) {
  const url = new URL(`${API_BASE}${pathname}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') {
      url.searchParams.set(name, String(value));
    }
  }
  url.searchParams.set('api_key', KEY);

  let response;
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    const reason = redact(error.message) || error.name || 'request failed';
    throw new Error(`network error (${reason})`);
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok || (Array.isArray(body?.errors) && body.errors.length > 0)) {
    throw new Error(describeApiError(response.status, body));
  }

  if (!body || typeof body !== 'object') {
    throw new Error('Hunter returned an invalid JSON response');
  }

  return body.data ?? null;
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

async function readCache(path) {
  try {
    await access(path);
  } catch {
    return undefined;
  }

  const raw = await readFile(path, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`cached file ${path} is not valid JSON`);
  }
}

async function printIfCached(outPath) {
  if (!outPath) return false;

  let cached;
  try {
    cached = await readCache(outPath);
  } catch (error) {
    fail(error.message);
    return true;
  }

  if (cached === undefined) return false;
  print(cached);
  return true;
}

async function emit(result, outPath) {
  if (!outPath) {
    print(result);
    return;
  }

  try {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  } catch (error) {
    fail(`could not write ${outPath}: ${redact(error.message)}`);
  }

  print(result);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function commandDomain(args) {
  const domain = cleanString(args.domain);
  if (!domain) {
    fail('domain requires --domain <company.com>.');
    return;
  }

  const outPath = cleanString(args.out);
  if (await printIfCached(outPath)) return;

  const department = cleanString(args.department) || 'it';
  const limit = args.limit === undefined ? 10 : Number(args.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    fail('--limit must be an integer between 1 and 100.');
    return;
  }

  let data;
  try {
    data = await hunterGet('/domain-search', { domain, department, limit });
  } catch (error) {
    fail(error.message);
    return;
  }

  const emails = Array.isArray(data?.emails) ? data.emails : [];
  const result = {
    organization: cleanString(data?.organization),
    pattern: cleanString(data?.pattern),
    acceptAll: Boolean(data?.accept_all),
    people: emails.map((person) => ({
      firstName: cleanString(person.first_name),
      lastName: cleanString(person.last_name),
      position: cleanString(person.position),
      email: cleanString(person.value),
      confidence: toNumber(person.confidence),
      linkedin: cleanString(person.linkedin),
    })),
  };

  await emit(result, outPath);
}

async function commandFind(args) {
  const domain = cleanString(args.domain);
  const first = cleanString(args.first);
  const last = cleanString(args.last);

  if (!domain || !first || !last) {
    fail('find requires --domain, --first and --last.');
    return;
  }

  const outPath = cleanString(args.out);
  if (await printIfCached(outPath)) return;

  let data;
  try {
    data = await hunterGet('/email-finder', {
      domain,
      first_name: first,
      last_name: last,
    });
  } catch (error) {
    fail(error.message);
    return;
  }

  await emit(
    {
      email: cleanString(data?.email),
      score: toNumber(data?.score),
    },
    outPath,
  );
}

async function commandVerify(args) {
  const email = cleanString(args.email);
  if (!email) {
    fail('verify requires --email <address>.');
    return;
  }

  const outPath = cleanString(args.out);
  if (await printIfCached(outPath)) return;

  let data;
  try {
    data = await hunterGet('/email-verifier', { email });
  } catch (error) {
    fail(error.message);
    return;
  }

  await emit(
    {
      email: cleanString(data?.email) || email,
      status: cleanString(data?.status),
      score: toNumber(data?.score),
    },
    outPath,
  );
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return [
    'Usage:',
    '  node scripts/hunter.mjs domain --domain razorpay.com [--out jobs/razorpay/hunter.json]',
    '  node scripts/hunter.mjs find --domain razorpay.com --first Rahul --last Sharma',
    '  node scripts/hunter.mjs verify --email rahul.sharma@razorpay.com',
    '',
    'Options:',
    '  --out          Cache the JSON here; reuse it instead of spending credits',
    '  --department   domain only: department filter (default: it)',
    '  --limit        domain only: 1-100 people (default: 10)',
    '',
    'If HUNTER_API_KEY is empty the script prints {"enabled": false}.',
  ].join('\n');
}

const KNOWN_OPTIONS = new Set([
  '--domain',
  '--out',
  '--first',
  '--last',
  '--email',
  '--department',
  '--limit',
]);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }

    if (!KNOWN_OPTIONS.has(arg)) {
      throw new Error(`unknown option ${arg}`);
    }

    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`missing value for ${arg}`);
    }
    args[arg.slice(2)] = value;
  }
  return args;
}

async function main() {
  const command = process.argv[2];

  if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h'
  ) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (!KEY) {
    print({ enabled: false });
    return;
  }

  let args;
  try {
    args = parseArgs(process.argv.slice(3));
  } catch (error) {
    fail(error.message);
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (command === 'domain') return commandDomain(args);
  if (command === 'find') return commandFind(args);
  if (command === 'verify') return commandVerify(args);

  fail(`unknown command "${command}".`);
  process.stderr.write(`${usage()}\n`);
  process.exitCode = 1;
}

main().catch((error) => {
  fail(`unexpected failure: ${redact(error.message)}`);
});
