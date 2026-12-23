// Finds a person's LinkedIn company page from their profile's experience links,
// matched to a company name with the mini AI. Returns a normalized company URL or null.
import { normalizeLinkedInCompanyUrl } from "../../lib/urls.js";
import { askMiniAI } from "../../lib/mini.ai.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

const slugOf = (url) => {
    const normalized = normalizeLinkedInCompanyUrl(url);
    return normalized ? (normalized.match(/\/company\/([^/]+)/)?.[1] || "").toLowerCase() : "";
};

const collectCompanyLinks = (page) => page.evaluate(() => {
    const seen = new Set();
    const out = [];

    for (const a of document.querySelectorAll("a[href]")) {
        if (!/linkedin\.com\/company\//i.test(a.href)) continue;
        const key = a.href.split("?")[0].replace(/\/+$/, "");
        if (seen.has(key)) continue;
        seen.add(key);

        const row = a.closest("li") || a.closest("[role='listitem']") || a.parentElement;
        out.push({
            href: a.href,
            text: (a.innerText || "").trim().slice(0, 120),
            context: ((row?.innerText || "")).replace(/\s+/g, " ").trim().slice(0, 300)
        });
    }

    return out;
});

export const getCompanyFromLinkedInUser = async (page, { profileUrl, companyName = null } = {}) => {
    try {
        await page.goto(profileUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(2500);

        const seen = new Set();
        const candidates = (await collectCompanyLinks(page))
            .map(c => ({ ...c, href: normalizeLinkedInCompanyUrl(c.href) }))
            .filter(c => c.href && !seen.has(c.href) && seen.add(c.href));

        if (!candidates.length) return null;
        if (!companyName) return candidates[0].href;

        const answer = await askMiniAI(
            "Pick the LinkedIn company page that best matches the given company name. Reply with ONLY the exact URL from the candidates, or NONE if nothing matches.",
            `Company name: ${companyName}\n\nCandidates:\n${JSON.stringify(candidates)}`
        );

        const picked = (answer || "").replace(/^["'`<]+|["'`>.,]+$/g, "");
        const pickedSlug = slugOf(picked) || picked.toLowerCase();

        const match = candidates.find(c => c.href === picked)
            || candidates.find(c => pickedSlug && slugOf(c.href) === pickedSlug)
            || candidates.find(c => pickedSlug && slugOf(c.href).includes(pickedSlug));

        log.info("members.getCompanyFromLinkedInUser", {
            profileUrl,
            companyName,
            candidates: candidates.length,
            matched: match?.href || null
        });

        return match?.href || null;
    } catch (error) {
        log.error("members.getCompanyFromLinkedInUser", error, { profileUrl });
        await saveErrorSnapshot("members.getCompanyFromLinkedInUser", page, error);
        return null;
    }
};
