#!/usr/bin/env node
/**
 * serp.mjs
 *
 * Tiny SerpApi Google search helper for research. Prints organic results as
 * {title, link, snippet}. The API key is read from .env and never printed.
 *
 * Usage:
 *   node scripts/serp.mjs "query text" [--gl fr] [--hl fr] [--num 10]
 */

import process from 'node:process';

try {
  process.loadEnvFile();
} catch {
  // .env is optional.
}

const KEY = process.env.SERPAPI_KEY?.trim() || '';
if (!KEY) {
  process.stdout.write(`${JSON.stringify({ enabled: false })}\n`);
  process.exit(0);
}

const argv = process.argv.slice(2);
const query = argv.find((arg) => !arg.startsWith('--') && argv[argv.indexOf(arg) - 1] !== '--gl' && argv[argv.indexOf(arg) - 1] !== '--hl' && argv[argv.indexOf(arg) - 1] !== '--num');

function option(name, fallback) {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? fallback : argv[index + 1] || fallback;
}

if (!query) {
  process.stderr.write('serp: usage: node scripts/serp.mjs "query" [--gl fr] [--num 10]\n');
  process.exitCode = 1;
} else {
  const url = new URL('https://serpapi.com/search.json');
  url.searchParams.set('engine', 'google');
  url.searchParams.set('q', query);
  url.searchParams.set('gl', option('gl', 'fr'));
  url.searchParams.set('hl', option('hl', 'fr'));
  url.searchParams.set('num', option('num', '10'));
  url.searchParams.set('api_key', KEY);

  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  const body = await response.json().catch(() => null);

  if (!response.ok || body?.error) {
    const message = String(body?.error || `HTTP ${response.status}`)
      .split(KEY)
      .join('[redacted]')
      .slice(0, 300);
    process.stderr.write(`serp: ${message}\n`);
    process.exitCode = 1;
  } else {
    const results = (body?.organic_results || []).map((item) => ({
      title: item.title ?? null,
      link: item.link ?? null,
      snippet: item.snippet ?? null,
      source: item.source ?? null,
    }));
    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
  }
}
