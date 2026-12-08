// Scrapes a member's external sites (GitHub, portfolio) and crawls the portfolio for emails.
import { getHostname, isSameWebsiteDomain, normalizeWebsiteUrl } from "../../lib/urls.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";
import { scrapePageContent } from "../pageScraper.js";
import { clip } from "./helpers.js";

const USEFUL_PAGE = /contact|about|connect|hire|work-with/i;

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

// What the main AI sees for a fetched site (no link list, keeps tokens down).
export const toWebsite = ({ url, title, text, emailCandidates }) => ({ url, title, text, emailCandidates });

// // Visits same-site pages linked from the portfolio (contact/about first).
// // `candidates` is a shared Set of emails: pages add to it, and the crawl stops
// // once it holds `target` emails or the shared budget runs out.
// export const crawlSite = async ({ page, site, budget, candidates, target }) => {
//     const root = getHostname(site.url);
//     const self = normalizeWebsiteUrl(site.url);

//     const queue = [...new Set(site.links.map(normalizeWebsiteUrl))]
//         .filter(url => url && url !== self && isSameWebsiteDomain(url, root))
//         .sort((a, b) => USEFUL_PAGE.test(b) - USEFUL_PAGE.test(a));

//     const pages = [];
//     for (const url of queue) {
//         if (budget.used >= budget.max || candidates.size >= target) break;
//         budget.used++;

//         const data = await scrapeExternalPage(page, url);
//         if (!data) continue;

//         data.emailCandidates.forEach(email => candidates.add(email));
//         pages.push(toWebsite(data));
//     }
//     return pages;
// };