#!/usr/bin/env node
/**
 * search-jobs.mjs
 *
 * Search JSearch (RapidAPI) and SerpApi Google Jobs in parallel, merge the
 * results, and print a de-duplicated JSON array to stdout.
 *
 * A query containing "," ";" or "|" is split into separate searches, so a
 * list of roles works. Use --no-split to keep the query literal.
 *
 * Usage:
 *   node scripts/search-jobs.mjs --query "..." --location "..." [--days 14]
 *
 * No dependencies. API keys are read from .env via process.loadEnvFile().
 * Keys are never printed.
 */

import process from 'node:process';

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

const API_KEY_NAMES = ['JSEARCH_RAPIDAPI_KEY', 'SERPAPI_KEY', 'HUNTER_API_KEY'];

/**
 * Load .env, but never let it override a value that was explicitly passed on
 * the command line. This is what makes
 *   JSEARCH_RAPIDAPI_KEY= node scripts/search-jobs.mjs ...
 * actually blank the key for that one run.
 */
function loadEnvironment() {
  const explicit = new Map();
  for (const name of API_KEY_NAMES) {
    if (Object.prototype.hasOwnProperty.call(process.env, name)) {
      explicit.set(name, process.env[name]);
    }
  }

  try {
    // process.loadEnvFile() is available in Node 20.12+ / 21.7+.
    process.loadEnvFile();
  } catch {
    // .env is optional; missing or unsupported is not fatal.
  }

  for (const [name, value] of explicit) {
    process.env[name] = value;
  }
}

loadEnvironment();

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function warn(message) {
  process.stderr.write(`search-jobs: ${message}\n`);
}

function sanitizeMessage(value, secret) {
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return '';
  if (secret) text = text.split(secret).join('[redacted]');
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

async function readErrorDetail(response, secret) {
  try {
    const text = await response.text();
    if (!text) return '';
    let value = text;
    try {
      const body = JSON.parse(text);
      value =
        body?.message ||
        body?.error?.message ||
        body?.error ||
        body?.detail ||
        text;
    } catch {
      // Keep the raw text.
    }
    return sanitizeMessage(value, secret);
  } catch {
    return '';
  }
}

async function fetchWithRetry(url, { headers = {}, timeoutMs = 30000, attempts = 2 } = {}) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // A fresh signal per attempt, otherwise a timed-out signal would abort
      // the retry immediately.
      return await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = error;
      const retryable =
        error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        error.name === 'TypeError';
      if (!retryable || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  throw lastError;
}

function cleanString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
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

function normalizeCompany(value) {
  return normalizeText(value)
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|gmbh|sas|sa|sarl|bv|nv|plc|co|company)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitle(value) {
  return normalizeText(value);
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

function tokenSimilarity(a, b) {
  const left = new Set(normalizeTitle(a).split(' ').filter(Boolean));
  const right = new Set(normalizeTitle(b).split(' ').filter(Boolean));
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  return intersection / new Set([...left, ...right]).size;
}

function similarTitle(a, b) {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return false;
  if (left === right) return true;

  if (tokenSimilarity(left, right) >= 0.6) return true;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length >= 8 && longer.includes(shorter)) return true;

  return levenshtein(left, right) / Math.max(left.length, right.length) <= 0.15;
}

function sameCompany(a, b) {
  const left = normalizeCompany(a);
  const right = normalizeCompany(b);
  if (!left || !right) return false;
  if (left === right) return true;
  return (
    (left.includes(right) || right.includes(left)) &&
    Math.min(left.length, right.length) >= 3
  );
}

function isEmpty(value) {
  return value === null || value === undefined || value === '';
}

function detailScore(job) {
  let score = 0;
  for (const key of [
    'title',
    'company',
    'location',
    'salary',
    'postedAt',
    'url',
    'source',
    'companyWebsite',
  ]) {
    if (!isEmpty(job[key])) score += 1;
  }
  if (job.remote) score += 1;
  return score;
}

function mergeJobs(a, b) {
  const base = detailScore(a) >= detailScore(b) ? a : b;
  const other = base === a ? b : a;
  const merged = { ...base };

  for (const key of [
    'title',
    'company',
    'location',
    'salary',
    'postedAt',
    'url',
    'source',
    'companyWebsite',
  ]) {
    if (isEmpty(merged[key]) && !isEmpty(other[key])) merged[key] = other[key];
  }

  merged.remote = Boolean(base.remote || other.remote);

  // Only label an item "both" when the duplicates really came from different
  // APIs. Two matches inside a single API stay attributed to that API.
  const apis = new Set();
  for (const api of [a.api, b.api]) {
    if (api === 'both') {
      apis.add('jsearch');
      apis.add('serpapi');
    } else if (api) {
      apis.add(api);
    }
  }
  merged.api = apis.size > 1 ? 'both' : [...apis][0] || base.api;

  return merged;
}

function dedupe(jobs) {
  const unique = [];
  let duplicates = 0;

  for (const job of jobs) {
    const index = unique.findIndex(
      (existing) =>
        sameCompany(existing.company, job.company) &&
        similarTitle(existing.title, job.title),
    );

    if (index === -1) {
      unique.push(job);
    } else {
      unique[index] = mergeJobs(unique[index], job);
      duplicates += 1;
    }
  }

  return { jobs: unique, duplicates };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return [
    'Usage:',
    '  node scripts/search-jobs.mjs --query "..." --location "..." [--days 14]',
    '',
    'Options:',
    '  --query        Job search query (required)',
    '  --location     Location to search near (required)',
    '  --days         Posted within N days (default: 14)',
    '  --country      Two-letter country code (default: fr)',
    '  --pages        Pages per query, 1-2 (default: 2, or 1 when split)',
    '  --max-queries  Maximum sub-queries when splitting (default: 5)',
    '  --no-split     Treat the whole query as one search',
    '  --stats        Print a summary to stderr',
    '',
    'A query containing "," ";" or "|" is split into separate searches so a',
    'list like "React, Node, SDE 2" works. Use --no-split to keep it literal.',
  ].join('\n');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--stats') {
      args.stats = true;
    } else if (arg === '--no-split') {
      args.split = false;
    } else if (
      ['--query', '--location', '--days', '--country', '--pages', '--max-queries'].includes(
        arg,
      )
    ) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`Missing value for ${arg}`);
      }
      args[arg.slice(2)] = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function datePostedForDays(days) {
  if (days <= 1) return 'today';
  if (days <= 3) return '3days';
  if (days <= 7) return 'week';
  if (days <= 30) return 'month';
  return 'all';
}

// ---------------------------------------------------------------------------
// Query splitting
// ---------------------------------------------------------------------------

// Commas, semicolons, pipes, and bullet characters separate distinct roles.
// Dashes and slashes are deliberately left alone (e.g. "Full-Stack", "React/Node").
const QUERY_SEPARATORS = /[,;|\n\r•·]+/;

function splitQuery(query) {
  const parts = String(query)
    .split(QUERY_SEPARATORS)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 2);

  const seen = new Set();
  const unique = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(part);
  }

  // If everything was too short to keep, fall back to the original query.
  return unique.length ? unique : [String(query).trim()];
}

// ---------------------------------------------------------------------------
// JSearch
// ---------------------------------------------------------------------------

function formatJSearchSalary(job) {
  if (!isEmpty(job.job_salary)) return cleanString(job.job_salary);

  const min = job.job_min_salary;
  const max = job.job_max_salary;
  if (min === null && max === null) return null;
  if (min === undefined && max === undefined) return null;

  const currency = job.job_salary_currency || '';
  const period = job.job_salary_period
    ? ` per ${String(job.job_salary_period).toLowerCase()}`
    : '';
  const range =
    min !== null && min !== undefined && max !== null && max !== undefined
      ? `${min}–${max}`
      : `${min ?? max}`;

  return cleanString(`${currency}${range}${period}`.replace(/^–|–$/g, ''));
}

function mapJSearchJob(job) {
  return {
    title: cleanString(job.job_title),
    company: cleanString(job.employer_name),
    location: cleanString(job.job_location || job.job_city),
    remote: Boolean(job.job_is_remote ?? job.job_work_from_home),
    salary: formatJSearchSalary(job),
    postedAt:
      cleanString(job.job_posted_at_datetime_utc) ||
      cleanString(job.job_posted_at),
    url: cleanString(job.job_apply_link) || cleanString(job.job_google_link),
    source: cleanString(job.job_publisher),
    api: 'jsearch',
    companyWebsite: cleanString(job.employer_website),
  };
}

async function fetchJSearchPage({ key, query, country, datePosted, cursor }) {
  const params = new URLSearchParams({
    query,
    country,
    date_posted: datePosted,
  });
  if (cursor) params.set('cursor', cursor);

  const response = await fetchWithRetry(
    `https://jsearch.p.rapidapi.com/search-v2?${params.toString()}`,
    {
      headers: {
        'X-RapidAPI-Key': key,
        'X-RapidAPI-Host': 'jsearch.p.rapidapi.com',
        accept: 'application/json',
      },
    },
  );

  if (!response.ok) {
    const detail = await readErrorDetail(response, key);
    const suffix = detail ? `: ${detail}` : '';
    if (response.status === 429) {
      throw new Error(`quota exceeded or rate limited (HTTP 429)${suffix}`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `key rejected or subscription inactive (HTTP ${response.status})${suffix}`,
      );
    }
    throw new Error(`request failed (HTTP ${response.status})${suffix}`);
  }

  const body = await response.json();
  if (body?.status === 'ERROR' || body?.error) {
    const detail = sanitizeMessage(
      body?.message || body?.error?.message || body?.error,
      key,
    );
    throw new Error(detail ? `API returned an error: ${detail}` : 'API returned an error');
  }

  return {
    jobs: Array.isArray(body?.data?.jobs) ? body.data.jobs : [],
    cursor: cleanString(body?.data?.cursor),
  };
}

async function searchJSearch({ queries, country, datePosted, pages }) {
  const key = process.env.JSEARCH_RAPIDAPI_KEY?.trim();
  if (!key) {
    warn('JSearch skipped: JSEARCH_RAPIDAPI_KEY is not set.');
    return { jobs: [], rawCount: 0, ok: false };
  }

  const mapped = [];
  let succeeded = false;
  let stop = false;

  for (let index = 0; index < queries.length && !stop; index++) {
    const query = queries[index];
    let cursor = null;
    let count = 0;

    for (let page = 0; page < pages; page++) {
      try {
        const { jobs, cursor: nextCursor } = await fetchJSearchPage({
          key,
          query,
          country,
          datePosted,
          cursor,
        });

        succeeded = true;
        count += jobs.length;
        for (const job of jobs) mapped.push(mapJSearchJob(job));
        cursor = nextCursor;
        if (!cursor || jobs.length === 0) break;
      } catch (error) {
        const suffix = page === 0 ? '' : ` on page ${page + 1}`;
        const label = queries.length > 1 ? ` for "${query}"` : '';
        warn(`JSearch failed${label}${suffix}: ${error.message}`);
        // Key/quota/network problems will affect every remaining query, so
        // stop instead of repeating the same failing request.
        stop = true;
        break;
      }
    }

    if (queries.length > 1 && !stop) {
      warn(`JSearch [${index + 1}/${queries.length}] "${query}": ${count}`);
    }
  }

  return { jobs: mapped, rawCount: mapped.length, ok: succeeded };
}

// ---------------------------------------------------------------------------
// SerpApi (Google Jobs)
// ---------------------------------------------------------------------------

const COUNTRY_NAMES = {
  fr: 'France',
  us: 'United States',
  gb: 'United Kingdom',
  uk: 'United Kingdom',
  ca: 'Canada',
  de: 'Germany',
  es: 'Spain',
  it: 'Italy',
  nl: 'Netherlands',
  be: 'Belgium',
  ch: 'Switzerland',
  in: 'India',
  sg: 'Singapore',
  au: 'Australia',
};

function stripUtmParameters(link) {
  if (!link) return null;
  try {
    const url = new URL(link);
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    // If it is not a valid URL, at least remove obvious utm_ parameters.
    return link
      .replace(/([?&])utm_[^=&]+=[^&]*&?/gi, '$1')
      .replace(/[?&]$/, '');
  }
}

function looksRemote(...values) {
  const haystack = values.filter(Boolean).join(' ').toLowerCase();
  return /(^|\b)(remote|télétravail|teletravail|work from home|home office|full remote|100% remote)(\b|$)/.test(
    haystack,
  );
}

function mapSerpApiJob(job) {
  const applyOptions = Array.isArray(job.apply_options) ? job.apply_options : [];
  const firstApply = applyOptions.find((option) => option?.link) || null;
  const postedAt = job.detected_extensions?.posted_at;
  const extensions = job.detected_extensions || {};

  // Google Jobs exposes an explicit work-from-home flag when it has one.
  // Only fall back to keyword matching on the short fields (never the full
  // description, which mentions "télétravail" in benefits and causes
  // on-site roles to be labelled remote).
  const remote =
    typeof extensions.work_from_home === 'boolean'
      ? extensions.work_from_home
      : looksRemote(job.title, job.location, extensions.schedule_type);

  return {
    title: cleanString(job.title),
    company: cleanString(job.company_name),
    location: cleanString(job.location),
    remote,
    salary: cleanString(job.detected_extensions?.salary),
    postedAt: cleanString(postedAt),
    url: stripUtmParameters(firstApply?.link),
    source: cleanString(job.via) || cleanString(firstApply?.title),
    api: 'serpapi',
    companyWebsite: cleanString(job.company_link),
  };
}

async function searchSerpApi({ queries, location, country, pages }) {
  const key = process.env.SERPAPI_KEY?.trim();
  if (!key) {
    warn('SerpApi skipped: SERPAPI_KEY is not set.');
    return { jobs: [], rawCount: 0, ok: false };
  }

  const countryName = COUNTRY_NAMES[country.toLowerCase()] || '';
  const searchLocation =
    countryName && !location.toLowerCase().includes(countryName.toLowerCase())
      ? `${location}, ${countryName}`
      : location;

  const mapped = [];
  let succeeded = false;
  let stop = false;

  for (let index = 0; index < queries.length && !stop; index++) {
    const query = queries[index];
    const base = new URL('https://serpapi.com/search.json');
    base.searchParams.set('engine', 'google_jobs');
    base.searchParams.set('q', query);
    base.searchParams.set('location', searchLocation);
    base.searchParams.set('gl', country.toLowerCase());
    base.searchParams.set('hl', country.toLowerCase() === 'fr' ? 'fr' : 'en');
    base.searchParams.set('api_key', key);

    let nextPageToken = null;
    let count = 0;

    for (let page = 0; page < pages; page++) {
      const url = new URL(base);
      if (nextPageToken) url.searchParams.set('next_page_token', nextPageToken);

      try {
        const response = await fetchWithRetry(url, {
          headers: { accept: 'application/json' },
        });

        if (!response.ok) {
          const detail = await readErrorDetail(response, key);
          const suffix = detail ? `: ${detail}` : '';
          if (response.status === 429) {
            throw new Error(`quota exceeded or rate limited (HTTP 429)${suffix}`);
          }
          if (response.status === 401 || response.status === 403) {
            throw new Error(
              `key rejected or subscription inactive (HTTP ${response.status})${suffix}`,
            );
          }
          throw new Error(`request failed (HTTP ${response.status})${suffix}`);
        }

        const body = await response.json();
        if (body?.error) {
          const message = String(body.error);
          // SerpApi reports "no results" as an error with HTTP 200. For one
          // term of a split query that is normal, so move on to the next.
          if (/hasn't returned any results|no results/i.test(message)) {
            succeeded = true;
            break;
          }
          const detail = sanitizeMessage(message, key);
          throw new Error(
            detail ? `API returned an error: ${detail}` : 'API returned an error',
          );
        }

        succeeded = true;
        const jobs = Array.isArray(body?.jobs_results) ? body.jobs_results : [];
        count += jobs.length;
        for (const job of jobs) mapped.push(mapSerpApiJob(job));

        nextPageToken = cleanString(body?.serpapi_pagination?.next_page_token);
        if (!nextPageToken || jobs.length === 0) break;
      } catch (error) {
        const suffix = page === 0 ? '' : ` on page ${page + 1}`;
        const label = queries.length > 1 ? ` for "${query}"` : '';
        warn(`SerpApi failed${label}${suffix}: ${error.message}`);
        // Auth, quota, or network failures will repeat for every query, so
        // stop rather than burning through the remaining terms.
        stop = true;
        break;
      }
    }

    if (queries.length > 1 && !stop) {
      warn(`SerpApi [${index + 1}/${queries.length}] "${query}": ${count}`);
    }
  }

  return { jobs: mapped, rawCount: mapped.length, ok: succeeded };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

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

  const query = cleanString(args.query);
  const location = cleanString(args.location);

  if (!query || !location) {
    warn('both --query and --location are required.');
    process.stderr.write(`${usage()}\n`);
    process.exitCode = 1;
    return;
  }

  const days = args.days === undefined ? 14 : Number(args.days);
  if (!Number.isFinite(days) || days <= 0) {
    warn('--days must be a positive number.');
    process.exitCode = 1;
    return;
  }
  if (args.country !== undefined && !/^[a-z]{2}$/i.test(args.country)) {
    warn('--country must be a two-letter country code.');
    process.exitCode = 1;
    return;
  }

  const pagesValue = args.pages === undefined ? null : Number(args.pages);
  if (
    pagesValue !== null &&
    (!Number.isInteger(pagesValue) || pagesValue < 1 || pagesValue > 2)
  ) {
    warn('--pages must be 1 or 2.');
    process.exitCode = 1;
    return;
  }

  const maxQueriesValue =
    args['max-queries'] === undefined ? 5 : Number(args['max-queries']);
  if (!Number.isInteger(maxQueriesValue) || maxQueriesValue < 1) {
    warn('--max-queries must be a positive integer.');
    process.exitCode = 1;
    return;
  }

  const country = (args.country || 'fr').toLowerCase();
  const datePosted = datePostedForDays(days);

  let queries = args.split === false ? [query] : splitQuery(query);
  if (queries.length > maxQueriesValue) {
    warn(
      `query has ${queries.length} parts; searching the first ${maxQueriesValue} ` +
        '(raise with --max-queries).',
    );
    queries = queries.slice(0, maxQueriesValue);
  }

  // Splitting already multiplies API calls, so default to one page per term
  // to stay within free-tier quotas. An explicit --pages always wins.
  const pages = pagesValue ?? (queries.length > 1 ? 1 : 2);

  if (queries.length > 1) {
    warn(`split into ${queries.length} searches: ${queries.join(' | ')}`);
  }

  const [jsearch, serpapi] = await Promise.all([
    searchJSearch({ queries, country, datePosted, pages }),
    searchSerpApi({ queries, location, country, pages }),
  ]);

  const { jobs, duplicates } = dedupe([...jsearch.jobs, ...serpapi.jobs]);

  if (!jsearch.ok && !serpapi.ok) {
    warn('both JSearch and SerpApi failed; returning an empty array.');
  }

  if (args.stats) {
    const scope = queries.length > 1 ? `queries=${queries.length} ` : '';
    warn(
      `summary ${scope}jsearch=${jsearch.rawCount} serpapi=${serpapi.rawCount} ` +
        `duplicates=${duplicates} unique=${jobs.length}`,
    );
  }

  process.stdout.write(`${JSON.stringify(jobs, null, 2)}\n`);
}

main().catch((error) => {
  warn(`unexpected failure: ${error.message}`);
  process.stdout.write('[]\n');
});
