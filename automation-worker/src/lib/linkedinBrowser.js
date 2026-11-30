import { chromium } from "playwright";
import path from "path";
import fs from "fs";

export const PROFILES_BASE = path.resolve(process.cwd(), "browser-profiles");

export const profileDir = (userId) =>
  path.join(PROFILES_BASE, `user_${String(userId)}`);

export const profileExists = (userId) => fs.existsSync(profileDir(userId));

// One launcher so the login browser and the scraper behave identically.
// A persistent profile can only be opened by ONE browser at a time, which is
// why the login browser must always be closed before scraping starts.
export const launchProfile = (userId, viewport = { width: 1280, height: 800 }) => {
  const dir = profileDir(userId);
  fs.mkdirSync(dir, { recursive: true });

  return chromium.launchPersistentContext(dir, {
    headless: false,
    viewport,
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"]
  });
};

const NAV_SELECTORS = ["#global-nav", "header.global-nav", "nav.global-nav", ".global-nav__me"];
const LOGGED_IN_PATH = /^\/(feed|jobs|mynetwork|messaging|notifications|in)(\/|$)/;

const isVisible = (page, selector) =>
  page.locator(selector).first().isVisible().catch(() => false);

// Returns: connected | waiting_for_login | verification_required | closed | error
export const checkLinkedInLogin = async (page) => {
  try {
    if (page.isClosed()) return "closed";

    const url = page.url();

    if (/checkpoint|challenge/i.test(url)) return "verification_required";
    // authwall = LinkedIn is asking you to sign in (not a security check).
    if (/authwall|\/login|\/signup|\/uas\//i.test(url)) return "waiting_for_login";
    if (!/^https:\/\/([a-z0-9-]+\.)?linkedin\.com/i.test(url)) return "waiting_for_login";

    // li_at is the session cookie. No cookie = not logged in, whatever the DOM says.
    const cookies = await page.context().cookies("https://www.linkedin.com");
    if (!cookies.some((cookie) => cookie.name === "li_at")) return "waiting_for_login";

    if (LOGGED_IN_PATH.test(new URL(url).pathname)) return "connected";

    for (const selector of NAV_SELECTORS) {
      if (await isVisible(page, selector)) return "connected";
    }

    return "waiting_for_login";
  } catch (error) {
    console.error("[BROWSER] Login check failed:", error.message);
    return page.isClosed() ? "closed" : "error";
  }
};

// Page may still be redirecting right after goto(), so re-check a few times.
// Stops early when we are clearly sitting on a login page.
export const waitForLoginState = async (page, attempts = 5, delayMs = 1000) => {
  let status = await checkLinkedInLogin(page);

  for (let i = 1; i < attempts && status === "waiting_for_login"; i++) {
    if (/authwall|\/login|\/signup|\/uas\//i.test(page.url())) break;
    await page.waitForTimeout(delayMs).catch(() => {});
    status = await checkLinkedInLogin(page);
  }

  return status;
};