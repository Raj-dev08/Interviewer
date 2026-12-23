# `automation-worker/src` Guide

Code-level breakdown of every file under `automation-worker/src`.

## Entry Points & Workers

### `src/index.js`
- **Role**: Express HTTP API server (`PORT` or `8001`).
- **Exports**: None (self-starting).
- **Flow**: Connects MongoDB via `connectDB()`, exposes `GET /health`, and mounts `/api/automation/browser`, `/api/automation`, `/api/job`, and `/api/qualification` behind `internalAuth`. (`/api/discovery` is commented out while merged into `/api/job/scrape` for isolated testing.)

### `src/jobs/job.worker.js`
- **Role**: BullMQ orchestrator worker on `"job"` (`concurrency: 1`) for `"ScrapeJobs"` (unchanged; paused in `userJob.controller.js` / `package.json` `dev` while testing discovery).
- **Flow**: Launches `launchProfile`, extracts jobs (`findJobIds`, `scrapeJob`), runs `companyQueue` and `socialQueue` in parallel, and persists `Job`, `EmailOutreach`, and `SocialOutreach` to MongoDB.

### `src/jobs/discovery.worker.js` & `src/jobs/discovery.producer.js`
- **Role**: BullMQ worker on `"discovery"` (`concurrency: 1`) handling `DiscoverAll`, `DiscoverJobs`, and `DiscoverCompanies` via `if / else if`, plus CLI producer (`npm run discover`).
- **Flow**: Runs free API adapters (`himalayas`, `remotive`, `arbeitnow`, `jobicy`) in parallel with Playwright YC discovery (`ycJobs.js`, `ycCompanies.js`), exports LinkedIn `storageState` once if connected, dispatches `companyQueue` (website + LinkedIn About) and `socialQueue` (LinkedIn members) in parallel via `Promise.allSettled`, prints structured cards via `printer.js`, and writes **nothing** to MongoDB.

### `src/jobs/company.worker.js` & `src/jobs/social.worker.js`
- **Role**: Parallel BullMQ workers on `"company"` (`ScrapeCompany`) and `"social"` (`ScrapeSocial`).
- **Flow**: Open isolated contexts via `launchEphemeralContext` (or `launchProfile` fallback) and return extracted emails, website, LinkedIn About, and members without DB writes.

## Controllers, Middleware & Routes

- `middleware/worker.middleware.js`: Exports `internalAuth` (`x-worker-api-key` + `x-user-id`).
- `controllers/userJob.controller.js` / `routes/userJob.routes.js`: `GET /`, `POST /scrape` (currently queues `enqueueDiscoveryJob({ userId, mode: "all" })` with LinkedIn `jobQueue` commented out for isolated testing).
- `controllers/jobprogress.controller.js`: `getJobsProgress`.
- `controllers/automation.controller.js` / `routes/automation.routes.js`: `GET /profile`, `PATCH /preferences`, `GET /linkedin/status`.
- `controllers/browser.controller.js` / `routes/browser.routes.js`: `POST /open`, `GET /status`, `POST /confirm`, `POST /close`.
- `controllers/userQualification.controller.js` / `routes/userQualification.routes.js`: `GET /`, `PATCH /`.

## Library (`src/lib`)

- `ai.js`, `mini.ai.js`: OpenAI client, `AI_MODEL`, `parseAIJson`, `askMiniAI`.
- `config.js`: LinkedIn limits + separate `YC_*`, `FREE_*`, and `DISCOVERY_*` limits.
- `db.js`, `redis.js`, `emails.js`, `urls.js`, `searchUrl.js`, `session.js`, `logger.js`, `errorSnapshot.js`, `linkedinBrowser.js`.
- Queues: `job.queue.js`, `company.queue.js`, `social.queue.js`, `discovery.queue.js`.

## Scrapers (`src/scrapers`)

- `pageScraper.js`: `scrapePageContent`.
- `jobs/`: `discovery.js` (`findJobIds`), `extract.js` (`scrapeJob`).
- `company/`: `index.js` (`scrapeCompanyPage`), `linkedin.js` (`scrapeLinkedInCompany`), `website.js` (`scrapeExternalCompanyWebsite`).
- `members/`: `index.js` (`scrapeAssociatedMembers`), `list.js`, `profile.js`, `external.js`, `helpers.js`, `cache.js`.
- `discovery/`: `ycJobs.js` (`discoverYCJobs`), `ycCompanies.js` (`discoverYCCompanies`), `freeApis.js` (`discoverFreeApiJobs`, `FREE_JOB_SOURCE_NAMES`), `printer.js`.
