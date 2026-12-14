#!/usr/bin/env node
/**
 * tracker.mjs
 *
 * Read and write ./tracker.json for outreach tracking. No dependencies.
 *
 * Usage:
 *   node scripts/tracker.mjs add --job SLUG --person "Name" --channel email|linkedin [--to ADDRESS_OR_URL]
 *   node scripts/tracker.mjs mark --id ID --status sent|replied
 *   node scripts/tracker.mjs due --days 5
 *   node scripts/tracker.mjs followed-up --id ID
 *   node scripts/tracker.mjs list --job SLUG
 */

import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const TRACKER_PATH = path.resolve(process.cwd(), 'tracker.json');
const CHANNELS = new Set(['email', 'linkedin']);
const STATUSES = new Set(['sent', 'replied']);
const FOLLOW_UP_LIMIT = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function usage() {
  return [
    'Usage:',
    '  node scripts/tracker.mjs add --job SLUG --person "Name" --channel email|linkedin [--to ADDRESS_OR_URL]',
    '  node scripts/tracker.mjs mark --id ID --status sent|replied',
    '  node scripts/tracker.mjs job-status --job SLUG --set applied|interviewing|rejected|offer',
    '  node scripts/tracker.mjs jobs',
    '  node scripts/tracker.mjs due --days 5 [--job SLUG]',
    '  node scripts/tracker.mjs followed-up --id ID',
    '  node scripts/tracker.mjs list --job SLUG',
    '',
    'Reads and writes ./tracker.json.',
  ].join('\n');
}

function fail(message) {
  process.stderr.write(`tracker: ${message}\n`);
  process.exitCode = 1;
}

function now() {
  return new Date().toISOString();
}

function clean(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }

    if (!arg.startsWith('--')) {
      throw new Error(`unexpected argument: ${arg}`);
    }

    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`missing value for ${arg}`);
    }
    args[arg.slice(2)] = value;
  }
  return args;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function readTracker() {
  let raw;
  try {
    raw = await readFile(TRACKER_PATH, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { jobs: {}, entries: [] };
    throw error;
  }

  if (!raw.trim()) return { jobs: {}, entries: [] };

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('tracker.json is not valid JSON');
  }

  // Backward compatible: old format was a JSON array of entries
  if (Array.isArray(parsed)) {
    return { jobs: {}, entries: parsed };
  }

  if (parsed && typeof parsed === 'object') {
    const jobs = parsed.jobs && typeof parsed.jobs === 'object' && !Array.isArray(parsed.jobs)
      ? parsed.jobs
      : {};
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    return { jobs, entries };
  }

  throw new Error('tracker.json must contain a JSON array or object');
}

async function writeTracker(data) {
  const temporary = `${TRACKER_PATH}.tmp`;
  await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(temporary, TRACKER_PATH);
}

function makeId(entries) {
  const taken = new Set(entries.map((entry) => String(entry.id)));
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = randomBytes(4).toString('hex');
    if (!taken.has(id)) return id;
  }
  throw new Error('could not generate a unique id');
}

function findEntry(entries, id) {
  const wanted = clean(id).toLowerCase();
  const entry = entries.find(
    (item) => String(item.id).toLowerCase() === wanted,
  );
  if (!entry) throw new Error(`no entry with id ${id}`);
  return entry;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function add(args) {
  const job = clean(args.job);
  const person = clean(args.person);
  const channel = clean(args.channel).toLowerCase();
  const to = clean(args.to);

  if (!job) throw new Error('add requires --job SLUG');
  if (!person) throw new Error('add requires --person "Name"');
  if (!CHANNELS.has(channel)) {
    throw new Error('--channel must be email or linkedin');
  }

  const data = await readTracker();
  const entry = {
    id: makeId(data.entries),
    job,
    person,
    channel,
    to: to || null,
    status: 'drafted',
    createdAt: now(),
    sentAt: null,
    followUps: 0,
  };

  data.entries.push(entry);
  await writeTracker(data);
  process.stdout.write(`${entry.id}\n`);
}

async function mark(args) {
  const id = clean(args.id);
  const status = clean(args.status).toLowerCase();

  if (!id) throw new Error('mark requires --id ID');
  if (!STATUSES.has(status)) {
    throw new Error('--status must be sent or replied');
  }

  const data = await readTracker();
  const entry = findEntry(data.entries, id);

  entry.status = status;
  if (status === 'sent') entry.sentAt = now();

  await writeTracker(data);
  print(entry);
}

async function jobStatus(args) {
  const job = clean(args.job);
  const status = clean(args.set).toLowerCase();

  if (!job) throw new Error('job-status requires --job SLUG');
  const allowed = new Set(['applied', 'interviewing', 'rejected', 'offer']);
  if (!allowed.has(status)) {
    throw new Error('--set must be one of: applied, interviewing, rejected, offer');
  }

  const data = await readTracker();
  data.jobs[job] = status;
  await writeTracker(data);
  print({ job, status });
}

async function jobs() {
  const data = await readTracker();
  const counts = new Map();
  for (const entry of data.entries) {
    const job = String(entry.job);
    if (!counts.has(job)) {
      counts.set(job, { drafted: 0, sent: 0, replied: 0 });
    }
    const c = counts.get(job);
    if (entry.status === 'drafted') c.drafted += 1;
    else if (entry.status === 'sent') c.sent += 1;
    else if (entry.status === 'replied') c.replied += 1;
  }

  const allJobs = new Set([...Object.keys(data.jobs || {}), ...counts.keys()]);
  const result = [...allJobs]
    .sort((a, b) => a.localeCompare(b))
    .map((job) => ({
      job,
      status: (data.jobs && data.jobs[job]) ? data.jobs[job] : null,
      counts: counts.get(job) || { drafted: 0, sent: 0, replied: 0 },
    }));

  print(result);
}

async function due(args) {
  const raw = clean(args.days);
  const days = Number(raw);

  if (!raw || !Number.isFinite(days) || days < 0) {
    throw new Error('due requires --days N (a non-negative number)');
  }

  const job = clean(args.job);
  const data = await readTracker();
  const cutoff = Date.now() - days * DAY_MS;

  const excluded = new Set(['interviewing', 'rejected', 'offer']);

  const result = data.entries
    .filter((entry) => entry.channel === 'email')
    .filter((entry) => entry.status === 'sent')
    .filter((entry) => Number(entry.followUps ?? 0) < FOLLOW_UP_LIMIT)
    .filter((entry) => {
      const jobStatus = data.jobs && data.jobs[entry.job];
      if (jobStatus && excluded.has(jobStatus)) return false;
      return true;
    })
    .filter((entry) => (job ? String(entry.job).toLowerCase() === job.toLowerCase() : true))
    .filter((entry) => {
      const sentAt = Date.parse(entry.sentAt);
      return Number.isFinite(sentAt) && sentAt <= cutoff;
    })
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));

  print(result);
}

async function followedUp(args) {
  const id = clean(args.id);
  if (!id) throw new Error('followed-up requires --id ID');

  const data = await readTracker();
  const entry = findEntry(data.entries, id);

  entry.followUps = Number(entry.followUps ?? 0) + 1;
  entry.sentAt = now();

  await writeTracker(data);
  print(entry);
}

async function list(args) {
  const job = clean(args.job);
  if (!job) throw new Error('list requires --job SLUG');

  const data = await readTracker();
  const wanted = job.toLowerCase();

  const result = data.entries
    .filter((entry) => String(entry.job).toLowerCase() === wanted)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  print(result);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const HANDLERS = {
  add,
  mark,
  'job-status': jobStatus,
  jobs,
  due,
  'followed-up': followedUp,
  list,
};

const ALLOWED_OPTIONS = {
  add: ['job', 'person', 'channel', 'to'],
  mark: ['id', 'status'],
  'job-status': ['job', 'set'],
  jobs: [],
  due: ['days', 'job'],
  'followed-up': ['id'],
  list: ['job'],
};

async function main() {
  const command = process.argv[2];

  if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h'
  ) {
    process.stdout.write(`${usage()}\n`);
    if (!command) process.exitCode = 1;
    return;
  }

  const handler = HANDLERS[command];
  if (!handler) {
    fail(`unknown command "${command}".`);
    process.stderr.write(`${usage()}\n`);
    return;
  }

  let args;
  try {
    args = parseArgs(process.argv.slice(3));
  } catch (error) {
    fail(error.message);
    process.stderr.write(`${usage()}\n`);
    return;
  }

  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  for (const key of Object.keys(args)) {
    if (!ALLOWED_OPTIONS[command].includes(key)) {
      fail(`unknown option --${key} for ${command}.`);
      return;
    }
  }

  try {
    await handler(args);
  } catch (error) {
    fail(error.message);
  }
}

main().catch((error) => {
  fail(error.message || 'unexpected failure');
});
