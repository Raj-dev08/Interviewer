# `automation-worker/src` Guide

Code-level breakdown of every file under `automation-worker/src`.

## Entry Points & Workers

### `src/index.js`
- **Role**: Express HTTP API server (`PORT` or `8001`).
- **Exports**: None (self-starting).
- **Flow**: Connects MongoDB via `connectDB()`, exposes `GET /health`, and mounts `/api/automation/browser`, `/api/automation`, `/api/job`, and `/api/qualification` behind `internalAuth`. Logs startup failures via `log.error` and exits with code `1`.

### `src/jobs/job.worker.js`
- **Role**: BullMQ orchestrator worker on the `"job"` queue (`concurrency: 1`) for `"ScrapeJobs"`.
- **Exports**: None (self-starting).
- **Flow**: Connects DB, validates `UserAutomation` and `browserSession.userConfirmedLogin`, launches the saved browser profile via `launchProfile`, checks login state, captures `context.storageState()` for parallel sub-workers, discovers job IDs (`findJobIds`), skips existing `Job` documents (`Job.exists`), scrapes each job (`scrapeJob`), dispatches `companyQueue` and `socialQueue` in parallel using `QueueEvents` + `Promise.allSettled`, merges deduped emails and `people` without saving to MongoDB, and returns `{ success, userId, startedAt, completedAt, durationMs, totalFound, totalScraped, totalSkipped, totalFailed, jobs }`.
- **Gotchas**: Error-tolerant: if `company.worker` or `social.worker` fails, the other's results and the job's own emails are still kept. Nothing is persisted to MongoDB.

### `src/jobs/company.worker.js`
- **Role**: BullMQ worker on the `"company"` queue (`concurrency: 1`) for `"ScrapeCompany"`.
- **Exports**: None (self-starting).
- **Flow**: Opens an isolated context via `launchEphemeralContext(storageState)` (or falls back to `launchProfile(userId)`), runs `scrapeCompanyPage`, and returns `{ companyUrl, website, emails }` without saving to MongoDB.

### `src/jobs/social.worker.js`
- **Role**: BullMQ worker on the `"social"` queue (`concurrency: 1`) for `"ScrapeSocial"`.
- **Exports**: None (self-starting).
- **Flow**: Skips non-LinkedIn URLs; otherwise opens an isolated context via `launchEphemeralContext(storageState)` (or `launchProfile(userId)`), runs `scrapeAssociatedMembers`, and returns `{ people, emails }` without saving to MongoDB.

## Controllers, Middleware & Routes

### `src/middleware/worker.middleware.js`
- **Exports**: `internalAuth`
- **Role**: Validates `x-worker-api-key` and `x-user-id` ObjectId, attaching `req.authenticatedUserId`.

### `src/controllers/*.js` & `src/routes/*.js`
- `automation.controller.js` / `automation.routes.js`: `GET /profile`, `PATCH /preferences`, `GET /linkedin/status`.
- `browser.controller.js` / `browser.routes.js`: `POST /open`, `GET /status`, `POST /confirm`, `POST /close`. Manages interactive login browsers; must close before `job.worker` opens the same persistent profile.
- `userJob.controller.js` / `userJob.routes.js`: `GET /`, `POST /scrape` (enqueues `"ScrapeJobs"` on `jobQueue`).
- `userQualification.controller.js` / `userQualification.routes.js`: `GET /`, `PATCH /`.

## Library (`src/lib`)

- `ai.js`: Exports `openai`, `AI_MODEL`, `parseAIJson`.
- `company.queue.js`: Exports `companyQueue` (`"company"`, `attempts: 1`, keeps last 100 completed/failed).
- `config.js`: Exports job, website crawl, and people scraping limit constants.
- `db.js`: Exports `connectDB`; logs via `log.error` and rethrows on failure.
- `emails.js`: Exports `isValidEmail`, `extractEmailsFromText`, `normalizeEmails`, `normalizeEmailEntries`.
- `errorSnapshot.js`: Exports `saveErrorSnapshot(where, page, error)` (writes `{ where, error, url, html }` JSON to `debug/` on failure) and `dumpResults(jobId, results)` (optional JSON dump to `debug/results-*.json`).
- `job.queue.js`: Exports `jobQueue` (`"job"`, 3 exponential retries).
- `linkedinBrowser.js`: Exports `PROFILES_BASE`, `profileDir`, `profileExists`, `launchProfile`, `launchEphemeralContext`, `checkLinkedInLogin`, `waitForLoginState`. `launchEphemeralContext` avoids Chromium `ProcessSingleton` profile locks across parallel workers.
- `logger.js`: Exports `log` (`{ start, done, error }`).
- `redis.js`: Exports `redis` (`ioredis` client from `UPSTASH_REDIS_URL`).
- `searchUrl.js`: Exports `buildSearchUrl`.
- `session.js`: Exports `markSessionInvalid`.
- `social.queue.js`: Exports `socialQueue` (`"social"`, `attempts: 1`, keeps last 100 completed/failed).
- `urls.js`: Exports `isLinkedInCompanyUrl`, `normalizeLinkedInCompanyUrl`, `getLinkedInAboutUrl`, `normalizeWebsiteUrl`, `getHostname`, `isSameWebsiteDomain`, `normalizePageUrl`.

## Models (`src/models`) & Prompts (`src/prompts`) & AI (`src/services`)

- `models/`: `job.model.js`, `emailoutreach.model.js`, `socialoutreach.model.js`, `user.model.js`, `userAutomationData.js`, `userJob.model.js`, `userQualification.js` (unchanged).
- `prompts/`: `jobExtraction.js`, `websiteDiscovery.js`, `linkSelection.js`, `websiteEmailExtraction.js`, `peopleSelection.js`, `profileAnalysis.js` (unchanged).
- `services/ai.service.js`: Exports `askAI`, `extractJobWithAI`, `discoverCompanyWebsite`, `selectUsefulWebsiteLinks`, `extractWebsiteEmailsWithAI`, `selectPeopleWithAI`, `analyzeProfileWithAI`.

## Scrapers (`src/scrapers`)

### `src/scrapers/pageScraper.js`
- **Exports**: `scrapePageContent` — scrolls page and returns `{ requestedUrl, url, title, text, links, emailCandidates }`.

### `src/scrapers/jobs/`
- `discovery.js`: Exports `findJobIds` — paginates LinkedIn job search and clicks `Posted`/`Reposted` rows to collect `currentJobId`s.
- `extract.js`: Exports `scrapeJob` — opens job page, runs `extractJobWithAI`, drops raw page data, returns `{ jobId, jobUrl, companyUrl, data }` (or `null` on error).
- `index.js`: Re-exports `findJobIds`, `scrapeJob`.

### `src/scrapers/company/`
- `linkedin.js`: Exports `scrapeLinkedInCompany` — scrapes LinkedIn company base + `/about/`, extracts LinkedIn emails, discovers official website via `discoverCompanyWebsite`.
- `website.js`: Exports `scrapeExternalCompanyWebsite` — BFS crawls external company site (`MAX_WEBSITE_PAGES`, `MAX_WEBSITE_DEPTH`), extracts emails in bottom-first batches, drops page text/links/crawl stats, merges deduped emails into `result.data.emails`.
- `index.js`: Exports `scrapeCompanyPage` — coordinates LinkedIn discovery + external website crawl.

### `src/scrapers/members/`
- `list.js`: Exports `getCompanySlug`, `classifyCompanySize`, `readCounts`, `extractCards`, `collectPeople`. Reads associated member count via `getByRole("heading")` → `h2` filter → `body` regex (`/([\d,]+)\s+associated members?/i`), and filters card noise lines (`degree connection`, `· 3rd`, mutuals, followers, action buttons) before reading `headline`.
- `profile.js`: Exports `GITHUB_RE`, `closeOverlays`, `scrapeProfile`, `scrapeContactInfo`, `collectLinks`, `checkCanMessage`, `scrapeExternalPage`, `crawlPersonalSites`. Unifies GitHub and personal-site fetching into `scrapeExternalPage` and enforces a shared `budget` object (`{ used, max }`).
- `cache.js`: Exports `cacheKey`, `loadCache`, `saveCache` for `outreach:company-people:<slug>` in Redis (`PEOPLE_CACHE_TTL`).
- `persist.js`: Exports `persistOutreach` (unwired, not called).
- `index.js`: Exports `scrapeAssociatedMembers` — runs AI target selection + bounded fallback, processes selected targets under shared `portfolioCrawlBudget`, caches state in Redis, returns slim `result.people` (`[{ name, category, isFounder, canMessage, url, emails }]`) and merges deduped emails into `result.data.emails`.
