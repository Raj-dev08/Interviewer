export const JOB_LIMIT = 3;
export const SKIP_JOBS = 0;
export const SEARCH_PAGE_SIZE = 25;

// Website crawling limits
export const COMPANY_TEXT_LIMIT = 10000;
export const MAX_WEBSITE_BATCHES = 8;
export const MAX_WEBSITE_PAGES = 2;
export const MAX_WEBSITE_DEPTH = 1;
export const WEBSITE_PAGE_WAIT = 1500;

// People scraping limits
export const PEOPLE_SELECT_LIMIT = 10;      // contacts the AI picks and we list
export const PEOPLE_EMAIL_TARGET = 5;       // stop deep email hunting after this many people have an email
export const PEOPLE_SMALL_COMPANY = 100;    // under this we also click "Show more results"
export const PEOPLE_POOL_LARGE = 20;        // candidates collected for big companies
export const PEOPLE_POOL_SMALL = 60;        // max candidates collected for small companies
export const PEOPLE_MAX_LOAD_MORE = 8;      // max "Show more results" clicks
export const PEOPLE_LIST_WAIT = 1800;
export const PEOPLE_PROFILE_TEXT_LIMIT = 3000;
export const PEOPLE_CACHE_TTL = 21600;       // seconds the company page state lives in Redis set at 6 hours by default
export const PEOPLE_MAX_PORTFOLIO_CRAWLS = 10; // total portfolio pages per company