// Visits a YC company profile page (workatastartup.com or ycombinator.com) and resolves
// the company name, official website, LinkedIn company page, and founder LinkedIn profiles.
import { DISCOVERY_NAV_TIMEOUT } from "../../lib/config.js";
import { normalizeWebsiteUrl, normalizeLinkedInCompanyUrl } from "../../lib/urls.js";
import { selectYCCompanyLinks } from "../../services/ai.service.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

const BLOCKED_HOSTS = /ycombinator\.com|workatastartup\.com|startupschool\.org|linkedin\.com|twitter\.com|x\.com|facebook\.com|instagram\.com|github\.com|news\.|crunchbase\.com|theorg\.com|wellfound\.com|indeed\.com|glassdoor\.com/i;

const readPageData = (page) => page.evaluate(() => {
    const raw = document.querySelector("[data-page]")?.getAttribute("data-page");
    let props = null;
    try { props = raw ? JSON.parse(raw).props : null; } catch { props = null; }

    return {
        url: location.href,
        title: document.title,
        name: document.querySelector("h1")?.innerText?.trim() || props?.company?.name || null,
        bodyText: (document.body?.innerText || "").slice(0, 20000),
        links: [...document.querySelectorAll("a[href]")]
            .map(a => ({ text: (a.innerText || "").trim().slice(0, 120), href: a.href }))
            .filter(l => l.href)
    };
});

const normalizeProfileKey = (url) => String(url || "").split("?")[0].replace(/\/+$/, "").toLowerCase();

const heuristicLinks = (links = []) => {
    let website = null;
    for (const link of links) {
        const normalized = normalizeWebsiteUrl(link.href);
        if (!normalized) continue;
        try {
            const host = new URL(normalized).hostname.toLowerCase();
            if (BLOCKED_HOSTS.test(host)) continue;
            // YC shows the company URL text as the domain itself on the header card.
            if (link.text && (/https?:\/\//i.test(link.text) || link.text.includes("."))) { website = normalized; break; }
            website ||= normalized;
        } catch { /* ignore */ }
    }

    const linkedinUrl = links.map(l => normalizeLinkedInCompanyUrl(l.href)).find(Boolean) || null;
    const founders = [];
    const seen = new Set();

    for (const link of links) {
        if (!/linkedin\.com\/in\//i.test(link.href)) continue;
        const key = normalizeProfileKey(link.href);
        if (seen.has(key)) continue;
        seen.add(key);
        founders.push({ name: link.text || null, role: "Founder", linkedin: link.href });
    }

    return { website, linkedinUrl, founders };
};

export const scrapeYCCompanyLinks = async (page, ycUrl, { companyName = null, timeout = DISCOVERY_NAV_TIMEOUT } = {}) => {
    try {
        await page.goto(ycUrl, { waitUntil: "domcontentloaded", timeout });
        await page.waitForTimeout(1200);

        const pageData = await readPageData(page);
        const name = companyName || pageData.name || null;
        const fallback = heuristicLinks(pageData.links);
        const ai = await selectYCCompanyLinks({ pageData, companyName: name }).catch(() => null);

        const website = normalizeWebsiteUrl(ai?.website) || fallback.website;
        const linkedinUrl = normalizeLinkedInCompanyUrl(ai?.linkedinCompany) || fallback.linkedinUrl;

        const founders = [];
        const seenFounders = new Set();
        const aiFounderUrls = Array.isArray(ai?.founders) ? ai.founders : [];

        for (const url of aiFounderUrls) {
            const key = normalizeProfileKey(url);
            if (seenFounders.has(key)) continue;
            seenFounders.add(key);
            founders.push({ name: null, role: "Founder", linkedin: url });
        }
        for (const f of fallback.founders) {
            const key = normalizeProfileKey(f.linkedin);
            if (seenFounders.has(key)) continue;
            seenFounders.add(key);
            founders.push(f);
        }

        log.info("ycCompanyPage.scrapeYCCompanyLinks", {
            url: ycUrl,
            company: name,
            website,
            linkedinUrl,
            founders: founders.length
        });

        return { name, slug: ycUrl.match(/\/companies\/([^/?#]+)/)?.[1] || null, website, linkedinUrl, founders, sourceUrl: ycUrl };
    } catch (error) {
        log.error("ycCompanyPage.scrapeYCCompanyLinks", error, { url: ycUrl });
        await saveErrorSnapshot("ycCompanyPage.scrapeYCCompanyLinks", page, error);
        return { name: companyName, slug: ycUrl.match(/\/companies\/([^/?#]+)/)?.[1] || null, website: null, linkedinUrl: null, founders: [], sourceUrl: ycUrl };
    }
};
