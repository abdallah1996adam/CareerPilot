<p align="center">
  <img src="assets/CareerPilot.jpeg" alt="CareerPilot logo" width="250">
</p>

# CareerPilot

CareerPilot is a job-search workflow run by six specialized agents in one Discord channel, connected through Switch AI console. They handle job searching, research, and writing, with local command-line tools in this repository supporting the work.

You make every decision. The agents prepare information and drafts; they never apply, email, or message anyone on your behalf. You choose what to pursue and send every communication yourself.

## 🤖 The six agents

| Agent          | Role                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------ |
| 🎯 `@scout`    | Saves your resume and preferences, finds matching jobs, and opens a Discord thread for each job. |
| 🔍 `@research` | Summarizes each company and identifies 2–3 engineers you could ask for a referral.               |
| 📄 `@resume`   | Writes a one-page resume tailored to each job, using only information that is true.              |
| ✉️ `@email`    | Drafts referral emails and one-click Gmail compose links; prepares follow-ups when you ask.      |
| 💬 `@linkedin` | Drafts connection notes and follow-up messages for you to send.                                  |
| 🧠 `@prep`     | After a company replies, prepares interview topics, likely questions, and a plan.                |

## 🧰 Tools included in this repository

- Search JSearch and Google Jobs through SerpApi, combine the results, and remove likely duplicates. A comma, semicolon, or pipe-separated query can search several roles at once.
- Check whether a posting appears in the current public job feeds for Greenhouse, Lever, or Ashby. Look up a posting by URL or search by company and title.
- Search Google’s organic results through SerpApi for company and role research.
- Use Hunter to search a company domain, find an address from a person’s name, and verify an email address.
- Track outreach and application stages in a local `tracker.json` file, including email follow-ups that are due.
- Create a Gmail compose link with a recipient, subject, and body already filled in. It opens a draft for you to review and send.
- Render an HTML resume to an A4 PDF with Puppeteer and Chromium.

The command-line scripts run directly with Node. The Discord channel is the agent workflow; these scripts provide supporting job-search tools.

## ⚙️ Requirements

- Node.js 20.12 or newer. This enables scripts to load environment variables from `.env` automatically.
- npm, to install Puppeteer for PDF generation.
- API keys for the search and contact research services you want to use. The job board checker and the other local tools do not require API keys.

## 🚀 Setup

```bash
npm install
cp .env.example .env
```

Add the keys for the services you want to use to `.env`:

| Environment variable   | Used for                                              |
| ---------------------- | ----------------------------------------------------- |
| `JSEARCH_RAPIDAPI_KEY` | JSearch job listings through RapidAPI                 |
| `SERPAPI_KEY`          | Google Jobs and Google organic search                 |
| `HUNTER_API_KEY`       | Hunter domain search, email finding, and verification |

The search providers are optional and can be used independently. With no JSearch or SerpApi key, the job search command returns an empty JSON array and prints a message explaining which providers were skipped. Hunter commands report that the integration is disabled when its key is missing.

## 🔎 Search for jobs

```bash
node scripts/search-jobs.mjs \
  --query "Frontend Engineer, React Developer" \
  --location "Paris" \
  --country fr \
  --days 14 \
  --stats
```

The command prints a JSON array with fields such as title, company, location, remote status, salary, posting date, application URL, and source. Results from JSearch and SerpApi are merged and likely duplicates are combined. Queries split on commas, semicolons, and pipes; use `--no-split` to keep a query as one phrase. Other options include `--pages 1|2` and `--max-queries N`.

## ✅ Check a job posting

```bash
node scripts/check-posting.mjs \
  --url "https://jobs.lever.co/company-name/posting-id"
```

Or search supported job boards by company and role:

```bash
node scripts/check-posting.mjs \
  --company "Company Name" \
  --title "Software Engineer"
```

Supported boards are Greenhouse, Lever, and Ashby. The command returns JSON with `found` and, when available, the title, company, location, URL, and description. It reads the boards’ public job feeds; it does not apply for the role.

## 🧭 Research companies and contacts

Use the SerpApi helper for regular Google search results:

```bash
node scripts/serp.mjs "Company Name careers and engineering team" --gl fr --hl en --num 10
```

Hunter commands use `HUNTER_API_KEY` and print JSON:

```bash
node scripts/hunter.mjs domain \
  --domain example.com \
  --out jobs/example-company/hunter.json

node scripts/hunter.mjs find \
  --domain example.com \
  --first Alex \
  --last Martin

node scripts/hunter.mjs verify --email alex@example.com
```

`domain` searches for people associated with a domain. `find` looks for an address using a name and domain, and `verify` checks an address. Supplying `--out` saves the JSON response; if that file already exists and the Hunter integration is enabled, the script prints the cached response instead of making another API request.

## 📄 Prepare a resume PDF

Copy the included one-page HTML template, replace its `{{...}}` placeholders, then render it:

```bash
mkdir -p jobs/example-company
cp scripts/resume-template.html jobs/example-company/resume.html
# Edit jobs/example-company/resume.html
node scripts/make-pdf.mjs jobs/example-company/resume.html
```

The PDF is saved beside the HTML file as `resume.pdf`. Puppeteer uses Chromium to render the page at A4 size with print backgrounds enabled.

## 📌 Track applications and outreach

Add a contact to the local tracker. The command prints an ID for later updates:

```bash
node scripts/tracker.mjs add \
  --job example-company-role \
  --person "Alex Martin" \
  --channel email \
  --to alex@example.com

node scripts/tracker.mjs mark --id ID --status sent
node scripts/tracker.mjs mark --id ID --status replied
```

Useful tracker commands:

```bash
node scripts/tracker.mjs due --days 5
node scripts/tracker.mjs followed-up --id ID
node scripts/tracker.mjs list --job example-company-role
node scripts/tracker.mjs jobs
node scripts/tracker.mjs job-status --job example-company-role --set interviewing
```

New contacts start as `drafted`; outreach can be marked `sent` or `replied`. Application stages can be set to `applied`, `interviewing`, `rejected`, or `offer`. The `due` command lists sent email outreach older than the requested number of days, up to two follow-ups per contact. It excludes jobs marked interviewing, rejected, or offer.

The tracker reads and writes `tracker.json` in the current working directory. Run tracker commands from the project directory to use the project’s tracker file.

## ✉️ Create a Gmail compose link

```bash
node scripts/links.mjs gmail \
  --to alex@example.com \
  --subject "Application for Software Engineer" \
  --body "Hello Alex, I am interested in the role..."
```

This prints a Gmail compose URL with the supplied fields encoded. The recipient is optional. The command creates a draft link; it does not send an email.

## 🔐 Local data and credentials

`.env`, `jobs/`, and `tracker.json` are ignored by Git. Keep API keys in `.env`, and treat job notes, contact research, resumes, and outreach records as local working data.
