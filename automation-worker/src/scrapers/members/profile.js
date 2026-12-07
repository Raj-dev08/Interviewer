// Scrapes one LinkedIn member's profile, contact info, messageability, and external pages.
import { PEOPLE_PROFILE_TEXT_LIMIT } from "../../lib/config.js";
import { normalizeWebsiteUrl } from "../../lib/urls.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { scrapePageContent } from "../pageScraper.js";

export const GITHUB_RE = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/?$/i;

const SKIP_FILE_EXT = /\.(pdf|png|jpe?g|gif|svg|webp|zip|rar|docx?|xlsx?|pptx?|mp4|mp3|css|js|xml)$/i;
const SKIP_HOSTS = /(^|\.)(linkedin\.com|github\.com|twitter\.com|x\.com|instagram\.com|facebook\.com|youtube\.com|leetcode\.com|neetcode\.io|medium\.com|substack\.com)$/i;

const clip = (text, limit) => (text || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit) || null;
const isLinkedIn = (href) => /(^|\.)linkedin\.com$/i.test(new URL(href).hostname);

const rootHost = (url) => {
    try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); }
    catch { return null; }
};

const isSameSite = (a, b) => {
    const ra = rootHost(a);
    const rb = rootHost(b);
    return Boolean(ra && rb && (ra === rb || ra.endsWith(`.${rb}`) || rb.endsWith(`.${ra}`)));
};

const isVisitableSite = (url) => {
    try {
        const parsed = new URL(url);
        return !SKIP_HOSTS.test(parsed.hostname.toLowerCase()) && !SKIP_FILE_EXT.test(parsed.pathname);
    } catch {
        return false;
    }
};

export const closeOverlays = async (page) => {
    for (const selector of ['button[aria-label="Dismiss"]', 'button[aria-label*="Close your conversation"]', 'button[aria-label="Close"]']) {
        const el = page.locator(selector).first();
        if (await el.isVisible().catch(() => false)) await el.click().catch(() => {});
    }
    await page.keyboard.press("Escape").catch(() => {});
};

export const scrapeProfile = async (page, person) => {
    await page.goto(person.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2000);

    const about = await page.locator('[data-testid="expandable-text-box"]').first().innerText({ timeout: 3000 }).catch(() => null);
    const activity = await page.locator('section:has(h2:has-text("Activity"))').first().innerText({ timeout: 3000 }).catch(() => null);

    return { about: clip(about, PEOPLE_PROFILE_TEXT_LIMIT), activity: clip(activity, 800) };
};

export const scrapeContactInfo = async (page, person) => {
    await page.goto(`${person.url}/overlay/contact-info/`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1800);

    const dialog = page.locator('[role="dialog"], .artdeco-modal').first();
    const text = await dialog.innerText({ timeout: 4000 }).catch(() => "");
    const anchors = await dialog.locator("a[href]").evaluateAll(els => els.map(a => a.href)).catch(() => []);

    await closeOverlays(page);
    return { text: clip(text, 1500), anchors };
};

export const collectLinks = (contact) => {
    const links = new Set();
    for (const href of contact.anchors) {
        if (href.startsWith("mailto:")) continue;
        const url = normalizeWebsiteUrl(href);
        if (!url) continue;
        try { if (!isLinkedIn(url)) links.add(url); } catch { /* ignore invalid url */ }
    }
    return [...links];
};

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

    await target.click({ timeout: 5000, noWaitAfter: true }).catch((error) => {
        log.error("members.checkCanMessage", error, { url: person.url });
    });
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

export const scrapeExternalPage = async (page, url) => {
    try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2000);
        const data = await scrapePageContent(page, url);

        return {
            url: data.url,
            title: data.title,
            text: clip(data.text, 8000),
            emailCandidates: data.emailCandidates,
            links: data.links.map(link => link.href)
        };
    } catch (error) {
        log.error("members.scrapeExternalPage", error, { url });
        await saveErrorSnapshot("members.scrapeExternalPage", page, error);
        return null;
    }
};

export const crawlPersonalSites = async ({ page, portfolioUrl, links, budget }) => {
    const websites = [];
    const visited = new Set();
    const queue = [...new Set([portfolioUrl, ...links])].filter(url => url && isVisitableSite(url)).slice(0, budget.max);

    while (queue.length && budget.used < budget.max) {
        const siteUrl = queue.shift();
        if (visited.has(siteUrl)) continue;
        visited.add(siteUrl);
        budget.used++;

        const site = await scrapeExternalPage(page, siteUrl);
        if (!site) continue;

        websites.push({ url: site.url, title: site.title, text: site.text, emailCandidates: site.emailCandidates });

        for (const href of site.links) {
            if (queue.length >= budget.max) break;
            const normalized = normalizeWebsiteUrl(href);
            if (normalized && isSameSite(normalized, site.url) && !visited.has(normalized) && !queue.includes(normalized)) {
                queue.push(normalized);
            }
        }
    }

    return websites;
};
