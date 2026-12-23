// Extracts company member count, classifies company size, and collects people cards.
import {
    PEOPLE_SMALL_COMPANY,
    PEOPLE_POOL_LARGE,
    PEOPLE_POOL_SMALL,
    PEOPLE_MAX_LOAD_MORE,
    PEOPLE_LIST_WAIT
} from "../../lib/config.js";

import { askMiniAI } from "../../lib/mini.ai.js";

const ASSOCIATED_MEMBERS_RE = /([\d,]+)\s+associated members?/i;

const parseMemberCount = (text) => {
    const match = text?.match(ASSOCIATED_MEMBERS_RE);
    if (!match) return null;
    const parsed = Number.parseInt(match[1].replace(/,/g, ""), 10);
    return Number.isInteger(parsed) ? parsed : null;
};

export const getCompanySlug = (linkedinUrl) => {
    const parts = new URL(linkedinUrl).pathname.split("/").filter(Boolean);
    const companyIndex = parts.indexOf("company");
    if (companyIndex === -1 || !parts[companyIndex + 1]) throw new Error("Invalid LinkedIn company URL");
    return parts[companyIndex + 1];
};

export const classifyCompanySize = (employeeCount) => {
    if (typeof employeeCount !== "number" || !Number.isInteger(employeeCount) || employeeCount < 0) return "unknown";
    return employeeCount < PEOPLE_SMALL_COMPANY ? "small" : "large";
};

export const readCounts = async (page) => {
    let countText = null;

    const roleHeading = page.getByRole("heading", { name: ASSOCIATED_MEMBERS_RE }).first();
    if (await roleHeading.waitFor({ state: "visible", timeout: 15000 }).then(() => true).catch(() => false)) {
        countText = await roleHeading.innerText({ timeout: 3000 }).catch(() => null);
    }

    if (parseMemberCount(countText) === null) {
        const h2Heading = page.locator("h2").filter({ hasText: ASSOCIATED_MEMBERS_RE }).first();
        if (await h2Heading.waitFor({ state: "visible", timeout: 3000 }).then(() => true).catch(() => false)) {
            countText = await h2Heading.innerText({ timeout: 3000 }).catch(() => null);
        }
    }

    if (parseMemberCount(countText) === null) {
        countText = await page.locator("body").innerText({ timeout: 3000 }).catch(() => null);
    }

    if (parseMemberCount(countText) === null) {
        const pageContext = (countText || "").slice(0, 8000);
        const system = `
            Extract the company's associated employee/member count from this LinkedIn company page text.

            Return ONLY a single integer representing the count.
            If no reliable count exists, return null.
        `;

        const user = ` PageContext: ${pageContext}`;
        const aiResult = await askMiniAI(system, user);

        const match = aiResult?.match(/\b\d[\d,]*\b/);
        const parsed = match
            ? Number.parseInt(match[0].replace(/,/g, ""), 10)
            : null;

        if (Number.isInteger(parsed) && parsed >= 0) {
            countText = `${parsed} associated members`;
        }
    }

    const employeeCount = parseMemberCount(countText);
    return { employeeCount, companySize: classifyCompanySize(employeeCount), employeeEstimate: employeeCount };
};

export const extractCards = (page) => page.evaluate(() => {
    const isNoiseLine = (line) =>
        /degree connection/i.test(line) ||
        /^(?:[·•]\s*)?(?:1st|2nd|3rd)\+?$/i.test(line) ||
        /^[·•]+$/.test(line) ||
        /mutual connection|followers/i.test(line) ||
        /^(Connect|Message|Follow|Pending)$/i.test(line);

    const seen = new Set();
    const cards = [];

    for (const anchor of document.querySelectorAll('a[href*="/in/"]')) {
        let url;
        try {
            const parsed = new URL(anchor.href);
            url = `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "");
        } catch { continue; }

        if (!/\/in\/[^/]+$/.test(url) || seen.has(url)) continue;

        const card = anchor.closest("li") || anchor.parentElement?.parentElement;
        if (!card) continue;

        const lines = card.innerText.split("\n").map(l => l.trim()).filter(Boolean);
        if (!lines.length) continue;

        const degreeMatch = lines.join(" ").match(/\b(1st|2nd|3rd)\b/i);
        const remaining = lines.slice(1).filter(line => !isNoiseLine(line));

        seen.add(url);
        cards.push({
            url,
            name: lines[0],
            degree: degreeMatch ? Number(degreeMatch[1][0]) : null,
            headline: remaining[0] || "",
            mutuals: lines.find(l => /mutual connection|followers/i.test(l)) || null,
            action: lines.find(l => /^(Connect|Message|Follow|Pending)$/i.test(l)) || null
        });
    }

    return cards.map((card, index) => ({ index, ...card }));
});

const loadMore = async (page) => {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(600);

    const button = page.getByRole("button", {
        name: "Show more results",
        exact: true
    }).first();

    if (!(await button.isVisible().catch(() => false))) return false;

    await button.scrollIntoViewIfNeeded().catch(() => { });
    await button.click();
    await page.waitForTimeout(PEOPLE_LIST_WAIT);

    return true;
};

export const collectPeople = async (page, employeeCount) => {
    const target = classifyCompanySize(employeeCount) === "large" ? PEOPLE_POOL_LARGE : PEOPLE_POOL_SMALL;
    let cards = await extractCards(page);
    let clicks = 0;

    while (cards.length < target && clicks < PEOPLE_MAX_LOAD_MORE) {
        if (!(await loadMore(page))) break;
        clicks++;
        const next = await extractCards(page);
        const grew = next.length > cards.length;
        cards = next;
        if (!grew) break;
    }

    return cards.slice(0, target);
};
