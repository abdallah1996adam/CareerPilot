#!/usr/bin/env node
/**
 * make-pdf.mjs
 *
 * Render a local HTML resume to an A4 PDF with Puppeteer.
 *
 * Usage:
 *   node scripts/make-pdf.mjs jobs/SLUG/resume.html
 *
 * Writes resume.pdf next to the HTML file (print backgrounds enabled) and
 * prints the PDF path and page count.
 */

import process from 'node:process';
import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';

function fail(message) {
  process.stderr.write(`make-pdf: ${message}\n`);
  process.exitCode = 1;
}

/**
 * Count pages without pulling in a PDF parser. Chrome writes one
 * "/Type /Page" dictionary per page. If the file uses object streams, fall
 * back to the page tree's "/Count" (the largest one is the root).
 */
function countPages(pdf) {
  // Puppeteer returns a Buffer in some versions and a Uint8Array in others;
  // Buffer.from normalises both before decoding.
  const text = Buffer.from(pdf).toString('latin1');

  const direct = text.match(/\/Type\s*\/Page(?![s\w])/g);
  if (direct?.length) return direct.length;

  const counts = [...text.matchAll(/\/Count\s+(\d+)/g)]
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));

  return counts.length ? Math.max(...counts) : 0;
}

async function main() {
  const inputArg = process.argv[2];

  if (!inputArg || inputArg === '--help' || inputArg === '-h') {
    process.stderr.write(
      'Usage: node scripts/make-pdf.mjs jobs/SLUG/resume.html\n',
    );
    if (!inputArg) process.exitCode = 1;
    return;
  }

  const inputPath = path.resolve(inputArg);
  const extension = path.extname(inputPath).toLowerCase();

  if (extension !== '.html' && extension !== '.htm') {
    fail(`expected an .html file, got ${path.basename(inputPath)}`);
    return;
  }

  try {
    await access(inputPath);
  } catch {
    fail(`file not found: ${inputPath}`);
    return;
  }

  const outputPath = path.join(path.dirname(inputPath), 'resume.pdf');

  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      // The input is local, trusted HTML. The Chromium sandbox is often
      // unavailable on Linux when user namespaces are restricted.
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const page = await browser.newPage();
    await page.goto(pathToFileURL(inputPath).href, {
      waitUntil: 'networkidle0',
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: {
        top: '12mm',
        right: '14mm',
        bottom: '12mm',
        left: '14mm',
      },
    });

    await writeFile(outputPath, pdf);

    const pages = countPages(pdf);
    process.stdout.write(`PDF: ${outputPath}\n`);
    process.stdout.write(`Pages: ${pages || 'unknown'}\n`);
  } catch (error) {
    fail(error.message || 'could not render PDF');
  } finally {
    if (browser) await browser.close();
  }
}

main().catch((error) => {
  fail(error.message || 'unexpected failure');
});
