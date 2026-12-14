#!/usr/bin/env node
/**
 * check-posting.mjs
 *
 * Check whether a public Greenhouse, Lever, or Ashby job posting is still open.
 *
 * Usage:
 *   node scripts/check-posting.mjs --url "https://jobs.lever.co/acme/1234..."
 *   node scripts/check-posting.mjs --company "Razorpay" --title "Frontend Engineer"
 *
 * No dependencies and no API key. Prints a JSON object to stdout.
 */

import process from 'node:process';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function warn(message) {
  process.stderr.write(`check-posting: ${message}\n`);
}

function cleanString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
}

function cleanDescription(value) {
  if (value === null || value === undefined) return null;
  const text = String(value)
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || null;
}

function titleCase(slug) {
  if (!slug) return null;
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function titleSimilarity(a, b) {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;

  const leftTokens = new Set(left.split(' ').filter(Boolean));
  const rightTokens = new Set(right.split(' ').filter(Boolean));
  let intersection = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) intersection += 1;
  }
  const jaccard =
    intersection / new Set([...leftTokens, ...rightTokens]).size;
  const editRatio =
    1 - levenshtein(left, right) / Math.max(left.length, right.length);

  return Math.max(jaccard, editRatio);
}

const LEGAL_SUFFIXES = new Set([
  'inc',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'gmbh',
  'sas',
  'sa',
  'sarl',
  'bv',
  'nv',
  'plc',
  'co',
  'company',
]);

function slugVariants(name) {
  const base = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  const words = base.split(/\s+/).filter(Boolean);
  const trimmedWords = words.filter((word) => !LEGAL_SUFFIXES.has(word));

  const variants = new Set();
  const add = (value) => {
    if (value) variants.add(value);
  };

  add(words.join(''));
  add(words.join('-'));
  add(words[0]);
  add(words.slice(0, 2).join(''));
  add(trimmedWords.join(''));
  add(trimmedWords.join('-'));
  add(trimmedWords[0]);

  return [...variants];
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  ccedil: 'ç',
  ecirc: 'ê',
  icirc: 'î',
  ocirc: 'ô',
  ucirc: 'û',
  uuml: 'ü',
  ouml: 'ö',
  auml: 'ä',
  euro: '€',
  copy: '©',
  reg: '®',
  trade: '™',
};

function decodeEntities(value) {
  return value
    .replace(/&#(\d+);/g, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => {
      const decoded = ENTITIES[name.toLowerCase()];
      return decoded === undefined ? match : decoded;
    });
}

function toPlainText(value) {
  if (value === null || value === undefined) return null;

  let text = String(value);
  // Greenhouse content is often double-escaped, so decode twice.
  for (let i = 0; i < 2; i++) text = decodeEntities(text);

  text = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return cleanDescription(
    text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n'),
  );
}

function normalizeUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    const path = url.pathname
      .replace(/\/+$/, '')
      .replace(/\/apply$/i, '');
    return `${url.hostname.toLowerCase()}${path}`.toLowerCase();
  } catch {
    return String(value).toLowerCase();
  }
}

function jobIdFromUrl(value) {
  if (!value) return null;
  try {
    const parts = new URL(value).pathname.split('/').filter(Boolean);
    return cleanString(parts[parts.length - 1]);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// URL parsing
// ---------------------------------------------------------------------------

function parseJobUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io') {
    if (parts[0] === 'embed') {
      const slug =
        url.searchParams.get('for') ||
        url.searchParams.get('board') ||
        null;
      const id =
        url.searchParams.get('token') ||
        url.searchParams.get('gh_jid') ||
        null;
      return slug ? { board: 'greenhouse', slug, id, host } : null;
    }

    const slug = parts[0] || null;
    const jobsIndex = parts.indexOf('jobs');
    const id =
      (jobsIndex >= 0 ? parts[jobsIndex + 1] : null) ||
      url.searchParams.get('gh_jid') ||
      null;
    return slug ? { board: 'greenhouse', slug, id, host } : null;
  }

  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const slug = parts[0] || null;
    const id = parts[1] || null;
    return slug ? { board: 'lever', slug, id, host } : null;
  }

  if (host === 'jobs.ashbyhq.com') {
    const slug = parts[0] || null;
    const id = parts[1] || null;
    return slug ? { board: 'ashby', slug, id, host } : null;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Board fetchers
// ---------------------------------------------------------------------------

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'careerpilot-check-posting/1.0',
    },
    signal: AbortSignal.timeout(30000),
  });

  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

function mapGreenhouseJob(job, slug) {
  return {
    board: 'greenhouse',
    id: cleanString(job.id),
    title: cleanString(job.title),
    company: cleanString(job.company_name) || titleCase(slug),
    location: cleanString(job.location?.name),
    url: cleanString(job.absolute_url),
    description: toPlainText(job.content),
    publishedAt: cleanString(job.first_published || job.updated_at),
  };
}

function mapLeverJob(job, slug) {
  const allLocations = Array.isArray(job.categories?.allLocations)
    ? job.categories.allLocations.filter(Boolean)
    : [];

  return {
    board: 'lever',
    id: cleanString(job.id),
    title: cleanString(job.text || job.title),
    company: titleCase(slug),
    location:
      cleanString(job.categories?.location) ||
      cleanString(allLocations.join(', ')),
    url: cleanString(job.hostedUrl || job.applyUrl),
    description:
      cleanDescription(job.descriptionPlain) ||
      toPlainText(job.description || job.descriptionBody),
    publishedAt: job.createdAt
      ? new Date(job.createdAt).toISOString()
      : null,
  };
}

function mapAshbyJob(job, slug) {
  const secondary = Array.isArray(job.secondaryLocations)
    ? job.secondaryLocations
        .map((entry) => cleanString(entry?.location))
        .filter(Boolean)
    : [];
  const locations = [...new Set([cleanString(job.location), ...secondary].filter(Boolean))];

  return {
    board: 'ashby',
    id: jobIdFromUrl(job.jobUrl || job.applyUrl),
    title: cleanString(job.title),
    company: titleCase(slug),
    location: locations.length ? locations.join('; ') : null,
    url: cleanString(job.jobUrl || job.applyUrl),
    description:
      cleanDescription(job.descriptionPlain) ||
      toPlainText(job.descriptionHtml),
    publishedAt: cleanString(job.publishedAt),
  };
}

async function fetchBoard(board, slug, host) {
  if (!slug) return null;

  if (board === 'greenhouse') {
    const url =
      `https://boards-api.greenhouse.io/v1/boards/` +
      `${encodeURIComponent(slug)}/jobs?content=true`;
    const data = await fetchJson(url);
    const jobs = Array.isArray(data?.jobs)
      ? data.jobs.map((job) => mapGreenhouseJob(job, slug))
      : [];
    return {
      board,
      slug,
      company: jobs.find((job) => job.company)?.company || titleCase(slug),
      jobs,
    };
  }

  if (board === 'lever') {
    const apiHost = host?.includes('jobs.eu.lever.co')
      ? 'https://api.eu.lever.co'
      : 'https://api.lever.co';
    const url = `${apiHost}/v0/postings/${encodeURIComponent(slug)}?mode=json`;
    const data = await fetchJson(url);
    const jobs = Array.isArray(data)
      ? data.map((job) => mapLeverJob(job, slug))
      : [];
    return { board, slug, company: titleCase(slug), jobs };
  }

  if (board === 'ashby') {
    const url =
      `https://api.ashbyhq.com/posting-api/job-board/` +
      `${encodeURIComponent(slug)}`;
    const data = await fetchJson(url);
    const jobs = Array.isArray(data?.jobs)
      ? data.jobs.map((job) => mapAshbyJob(job, slug))
      : [];
    return { board, slug, company: titleCase(slug), jobs };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

function notFound({ board = null, company = null, title = null, url = null }) {
  return {
    found: false,
    board,
    url,
    title,
    company,
    location: null,
    description: null,
  };
}

function toResult(job, overrides = {}) {
  return {
    found: true,
    board: job.board,
    url: job.url,
    title: job.title,
    company: overrides.company || job.company,
    location: job.location,
    description: job.description,
  };
}

function matchesId(job, wantedId) {
  const wanted = String(wantedId).toLowerCase();
  if (String(job.id ?? '').toLowerCase() === wanted) return true;

  const normalized = normalizeUrl(job.url);
  return normalized.endsWith(`/${wanted}`) || normalized.includes(`/${wanted}/`);
}

async function lookupByUrl(rawUrl) {
  const parsed = parseJobUrl(rawUrl);
  if (!parsed) {
    warn('unsupported job URL; expected a Greenhouse, Lever, or Ashby URL.');
    return notFound({ url: rawUrl });
  }

  let board;
  try {
    board = await fetchBoard(parsed.board, parsed.slug, parsed.host);
  } catch (error) {
    if (error.status === 404) {
      return notFound({
        board: parsed.board,
        company: titleCase(parsed.slug),
        url: rawUrl,
      });
    }
    warn(`${parsed.board} request failed: ${error.message}`);
    return notFound({
      board: parsed.board,
      company: titleCase(parsed.slug),
      url: rawUrl,
    });
  }

  if (!board) {
    return notFound({
      board: parsed.board,
      company: titleCase(parsed.slug),
      url: rawUrl,
    });
  }

  let job = null;
  if (parsed.id) {
    job = board.jobs.find((candidate) => matchesId(candidate, parsed.id));
  }
  if (!job) {
    const target = normalizeUrl(rawUrl);
    job = board.jobs.find(
      (candidate) => normalizeUrl(candidate.url) === target,
    );
  }

  if (!job) {
    return notFound({
      board: parsed.board,
      company: board.company || titleCase(parsed.slug),
      url: rawUrl,
    });
  }

  return toResult(job);
}

async function lookupByCompany(companyArg, titleArg) {
  const company = cleanString(companyArg);
  const title = cleanString(titleArg);

  if (!company || !title) {
    return notFound({ company, title });
  }

  const slugs = slugVariants(company);
  const attempts = [];
  for (const board of ['greenhouse', 'lever', 'ashby']) {
    for (const slug of slugs) attempts.push({ board, slug });
  }

  const settled = await Promise.allSettled(
    attempts.map((attempt) => fetchBoard(attempt.board, attempt.slug)),
  );

  const candidates = [];
  let networkError = null;

  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value) {
      candidates.push(...result.value.jobs);
    } else if (
      result.status === 'rejected' &&
      result.reason?.status !== 404
    ) {
      networkError = result.reason;
    }
  }

  if (!candidates.length) {
    if (networkError) {
      warn(`could not reach some job boards: ${networkError.message}`);
    }
    return notFound({ company, title });
  }

  let best = null;
  for (const job of candidates) {
    const score = titleSimilarity(title, job.title);
    if (!best || score > best.score) best = { job, score };
  }

  if (!best || best.score < 0.35) {
    return notFound({ company, title });
  }

  return toResult(best.job, { company });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return [
    'Usage:',
    '  node scripts/check-posting.mjs --url "https://jobs.lever.co/acme/1234..."',
    '  node scripts/check-posting.mjs --company "Razorpay" --title "Frontend Engineer"',
    '',
    'Supported boards: Greenhouse, Lever, Ashby',
  ].join('\n');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (['--url', '--company', '--title'].includes(arg)) {
      const value = argv[++i];
      if (value === undefined) {
        throw new Error(`Missing value for ${arg}`);
      }
      args[arg.slice(2)] = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    warn(error.message);
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  if (args.url) {
    const result = await lookupByUrl(args.url);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (args.company && args.title) {
    const result = await lookupByCompany(args.company, args.title);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  warn('provide either --url or both --company and --title.');
  process.stderr.write(`${usage()}\n`);
  process.exitCode = 1;
}

main().catch((error) => {
  warn(`unexpected failure: ${error.message}`);
  process.stdout.write(
    `${JSON.stringify(
      {
        found: false,
        board: null,
        url: null,
        title: null,
        company: null,
        location: null,
        description: null,
      },
      null,
      2,
    )}\n`,
  );
});
