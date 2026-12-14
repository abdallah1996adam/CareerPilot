#!/usr/bin/env node
/**
 * links.mjs
 *
 * Build shareable compose links without any dependencies.
 *
 * Usage:
 *   node scripts/links.mjs gmail [--to a@b.com] --subject "..." --body "..."
 *
 * Prints a Gmail compose URL with every parameter percent-encoded.
 */

import process from 'node:process';

const GMAIL_BASE = 'https://mail.google.com/mail/?view=cm&fs=1';

function usage() {
  return [
    'Usage:',
    '  node scripts/links.mjs gmail [--to a@b.com] --subject "..." --body "..."',
    '',
    'Options:',
    '  --to       Recipient address (optional; the To field stays empty)',
    '  --subject  Email subject (required)',
    '  --body     Email body (required)',
  ].join('\n');
}

function fail(message) {
  process.stderr.write(`links: ${message}\n`);
  process.exitCode = 1;
}

/** Strict RFC 3986 percent-encoding (also escapes !'()*). */
function encode(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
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

function main() {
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

  if (command !== 'gmail') {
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

  const allowed = new Set(['to', 'subject', 'body']);
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      fail(`unknown option --${key}.`);
      return;
    }
  }

  if (args.subject === undefined || args.body === undefined) {
    fail('gmail requires both --subject and --body.');
    process.stderr.write(`${usage()}\n`);
    return;
  }

  const link =
    `${GMAIL_BASE}&to=${encode(args.to ?? '')}` +
    `&su=${encode(args.subject)}` +
    `&body=${encode(args.body)}`;

  process.stdout.write(`${link}\n`);

  if (link.length > 2000) {
    process.stderr.write(
      `links: warning: Gmail link is ${link.length} characters (over 2000); ` +
        'some clients may truncate it.\n',
    );
  }
}

main();
