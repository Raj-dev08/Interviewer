// Clicks LinkedIn search results across paginated pages to collect job IDs.
import { SEARCH_PAGE_SIZE } from "../../lib/config.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

const getPageUrl = (searchUrl, offset) => {
    const url = new URL(searchUrl);
    url.searchParams.delete("currentJobId");
    if (offset > 0) url.searchParams.set("start", String(offset));
    else url.searchParams.delete("start");
    return url.toString();
};

const getClickTargets = (page) => page.evaluate(() => {
    const isVisible = el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const isPosted = el => /^(?:Posted|Reposted)\s+/i.test((el.innerText || "").replace(/\s+/g, " ").trim());
    const matches = [...document.querySelectorAll("body *")].filter(el => isVisible(el) && isPosted(el));
    return matches
        .filter(el => ![...el.children].some(child => isPosted(child)))
        .map((el, index) => ({ index, text: (el.innerText || "").replace(/\s+/g, " ").trim() }));
});

const clickTarget = (page, index) => page.evaluate((targetIndex) => {
    const isVisible = el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const isPosted = el => /^(?:Posted|Reposted)\s+/i.test((el.innerText || "").replace(/\s+/g, " ").trim());
    const matches = [...document.querySelectorAll("body *")].filter(el => isVisible(el) && isPosted(el));
    const target = matches.filter(el => ![...el.children].some(child => isPosted(child)))[targetIndex];
    if (!target) return false;
    target.scrollIntoView({ behavior: "instant", block: "center" });
    target.click();
    return true;
}, index);

export const findJobIds = async (page, limit = 4, skip = 0, searchUrl) => {
    const collected = new Set();
    let pageOffset = Math.floor(skip / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE;
    let skipOnFirstPage = skip % SEARCH_PAGE_SIZE;

    await page.goto(getPageUrl(searchUrl, pageOffset), { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(3500);

    while (collected.size < limit) {
        const targets = await getClickTargets(page);
        if (!targets.length) break;

        const batch = targets.slice(skipOnFirstPage);
        skipOnFirstPage = 0;

        for (const target of batch) {
            if (collected.size >= limit) break;
            try {
                const prevId = await page.evaluate(() => new URL(window.location.href).searchParams.get("currentJobId"));
                if (!(await clickTarget(page, target.index))) continue;

                let nextId = null;
                for (let i = 0; i < 8; i++) {
                    await page.waitForTimeout(500);
                    nextId = await page.evaluate(() => new URL(window.location.href).searchParams.get("currentJobId"));
                    if (nextId && nextId !== prevId) break;
                }

                if (nextId && nextId !== prevId) collected.add(nextId);
            } catch (error) {
                log.error("jobs.findJobIds", error, { url: page.url() });
                await saveErrorSnapshot("jobs.findJobIds", page, error);
            }
        }

        if (collected.size >= limit) break;

        pageOffset += SEARCH_PAGE_SIZE;
        await page.goto(getPageUrl(searchUrl, pageOffset), { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(3500);
    }

    return [...collected].slice(0, limit);
};
