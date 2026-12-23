// Launches persistent Playwright profiles and checks LinkedIn authentication state.
import { chromium } from "playwright";
import path from "path";
import fs from "fs";
import { log } from "./logger.js";

export const PROFILES_BASE = path.resolve(process.cwd(), "browser-profiles");

export const profileDir = (userId) =>
    path.join(PROFILES_BASE, `user_${String(userId)}`);

export const profileExists = (userId) => fs.existsSync(profileDir(userId));

// Snapshot of the LinkedIn session so parallel workers can use launchEphemeralContext
// without locking the persistent profile dir.
const STORAGE_STATE_FILE = "storage-state.json";

export const saveStorageState = (userId, state) => {
    try {
        fs.writeFileSync(path.join(profileDir(userId), STORAGE_STATE_FILE), JSON.stringify(state));
    } catch (error) {
        log.error("linkedinBrowser.saveStorageState", error, { userId });
    }
};

export const loadStorageState = (userId) => {
    try {
        const file = path.join(profileDir(userId), STORAGE_STATE_FILE);
        return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    } catch (error) {
        log.error("linkedinBrowser.loadStorageState", error, { userId });
        return null;
    }
};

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

// Launches an isolated browser context from exported session state so parallel workers never lock the same profile dir.
export const launchEphemeralContext = async (storageState, viewport = { width: 1366, height: 900 }, { headless = false } = {}) => {
    const browser = await chromium.launch({
        headless,
        args: ["--disable-blink-features=AutomationControlled"],
        ignoreDefaultArgs: ["--enable-automation"]
    });
    const context = await browser.newContext(storageState ? { viewport, storageState } : { viewport });
    return {
        context,
        close: async () => {
            await context.close().catch(() => {});
            await browser.close().catch(() => {});
        }
    };
};

const NAV_SELECTORS = ["#global-nav", "header.global-nav", "nav.global-nav", ".global-nav__me"];
const LOGGED_IN_PATH = /^\/(feed|jobs|mynetwork|messaging|notifications|in)(\/|$)/;

const isVisible = (page, selector) =>
    page.locator(selector).first().isVisible().catch(() => false);

export const checkLinkedInLogin = async (page) => {
    try {
        if (page.isClosed()) return "closed";

        const url = page.url();

        if (/checkpoint|challenge/i.test(url)) return "verification_required";
        if (/authwall|\/login|\/signup|\/uas\//i.test(url)) return "waiting_for_login";
        if (!/^https:\/\/([a-z0-9-]+\.)?linkedin\.com/i.test(url)) return "waiting_for_login";

        const cookies = await page.context().cookies("https://www.linkedin.com");
        if (!cookies.some((cookie) => cookie.name === "li_at")) return "waiting_for_login";

        if (LOGGED_IN_PATH.test(new URL(url).pathname)) return "connected";

        for (const selector of NAV_SELECTORS) {
            if (await isVisible(page, selector)) return "connected";
        }

        return "waiting_for_login";
    } catch (error) {
        log.error("linkedinBrowser.checkLinkedInLogin", error);
        return page.isClosed() ? "closed" : "error";
    }
};

export const waitForLoginState = async (page, attempts = 5, delayMs = 1000) => {
    let status = await checkLinkedInLogin(page);

    for (let i = 1; i < attempts && status === "waiting_for_login"; i++) {
        if (/authwall|\/login|\/signup|\/uas\//i.test(page.url())) break;
        await page.waitForTimeout(delayMs).catch(() => {});
        status = await checkLinkedInLogin(page);
    }

    return status;
};
