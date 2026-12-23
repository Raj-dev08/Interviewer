// Scrapes one LinkedIn member's own pages: profile, contact overlay, and message availability.
import { PEOPLE_PROFILE_TEXT_LIMIT } from "../../lib/config.js";
import { extractEmailsFromText } from "../../lib/emails.js";
import { log } from "../../lib/logger.js";
import { scrapePageContent } from "../pageScraper.js";
import { clip, externalLinks } from "./helpers.js";

const MAX_PROFILE_LINKS = 20;

export const closeOverlays = async (page) => {
    for (const selector of ['button[aria-label="Dismiss"]', 'button[aria-label*="Close your conversation"]', 'button[aria-label="Close"]']) {
        const el = page.locator(selector).first();
        if (await el.isVisible().catch(() => false)) await el.click().catch(() => { });
    }
    await page.keyboard.press("Escape").catch(() => { });
};

// Profile page: about, activity, and every non-LinkedIn link on the page.
export const scrapeProfile = async (page, person) => {
    await page.goto(person.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2000);

    const data = await scrapePageContent(page, person.url);
    const textOf = (selector) => page.locator(selector).first().innerText({ timeout: 3000 }).catch(() => null);
    const [about, activity] = await Promise.all([
        textOf('[data-testid="expandable-text-box"]'),
        textOf('section:has(h2:has-text("Activity"))')
    ]);

    return {
        about: clip(about, PEOPLE_PROFILE_TEXT_LIMIT),
        activity: clip(activity, 800),
        links: externalLinks(data.links.map(link => link.href)).slice(0, MAX_PROFILE_LINKS)
    };
};

// Contact overlay: raw text, emails (text + mailto), and non-LinkedIn links.
export const scrapeContactInfo = async (page, person) => {
    await page.goto(`${person.url}/overlay/contact-info/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1800);

    const dialog = page.locator('[role="dialog"], .artdeco-modal').first();
    const text = await dialog.innerText({ timeout: 4000 }).catch(() => "");
    const hrefs = await dialog.locator("a[href]").evaluateAll(els => els.map(a => a.href)).catch(() => []);

    await closeOverlays(page);
    return {
        text: clip(text, 1500),
        emails: extractEmailsFromText([text, ...hrefs].join(" ")),
        links: externalLinks(hrefs)
    };
};

// Must run while the profile page is open.
export const checkCanMessage = async (page, person) => {
    const firstName = person.name.split(" ")[0].toLowerCase();
    const buttons = page.locator("main").locator("button, a").filter({ hasText: /^\s*Message\s*$/ });
    const count = Math.min(await buttons.count(), 6);
    if (!count) return { canMessage: false, reason: "no_message_button" };

    let target = buttons.first();
    for (let i = 0; i < count; i++) {
        const label = ((await buttons.nth(i).getAttribute("aria-label").catch(() => "")) || "").toLowerCase();
        if (label.includes(firstName)) { target = buttons.nth(i); break; }
    }

    // LinkedIn re-renders buttons constantly, so the first click can stall on "stable" - retry once with force.
    let clicked = false;
    for (let attempt = 0; attempt < 2 && !clicked; attempt++) {
        clicked = await target.click({ timeout: 5000, noWaitAfter: true, force: attempt > 0 })
            .then(() => true)
            .catch((error) => {
                log.warn("members.checkCanMessage.click", { attempt: attempt + 1, error: error.message, url: person.url });
                return false;
            });
        if (!clicked) await page.waitForTimeout(1000);
    }

    if (!clicked) return { canMessage: false, reason: "click_failed" };

    await page.waitForTimeout(1500);

    let blocked = false;
    const dialogs = page.locator('[role="dialog"], [role="alertdialog"], .artdeco-modal');
    const dialogCount = Math.min(await dialogs.count().catch(() => 0), 6);

    for (let i = 0; i < dialogCount; i++) {
        const dialog = dialogs.nth(i);
        if (!(await dialog.isVisible().catch(() => false))) continue;
        if (await dialog.locator('.msg-form, [contenteditable="true"], textarea').count().catch(() => 0)) continue;
        blocked = true;
        break;
    }

    await closeOverlays(page);
    return { canMessage: !blocked, reason: blocked ? "overlay_blocked" : "ok" };
};

// Everything LinkedIn itself can tell us about one person, in a fixed order.
// Links are { url, source }; contact links (the person's own) come first and win duplicates.
export const getAllInfo = async (page, person) => {
    const profile = await scrapeProfile(page, person);
    const { canMessage } = await checkCanMessage(page, person);
    const contact = await scrapeContactInfo(page, person);

    const byUrl = new Map();
    for (const [urls, source] of [[contact.links, "contact"], [profile.links, "profile"]]) {
        for (const url of urls) if (!byUrl.has(url)) byUrl.set(url, { url, source });
    }

    return { profile, contact, canMessage, links: [...byUrl.values()] };
};