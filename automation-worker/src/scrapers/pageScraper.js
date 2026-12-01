import { extractEmailsFromText, normalizeEmails } from "../lib/emails.js";
import { WEBSITE_PAGE_WAIT } from "../lib/config.js";

// REUSABLE PAGE EXTRACTION

export const scrapePageContent = async (page, url = null) => {
    await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
    }).catch(() => {});

    await page.waitForTimeout(WEBSITE_PAGE_WAIT);

    const pageData = await page.evaluate(() => {
        const links = [...document.querySelectorAll("a[href]")]
            .map(anchor => ({
                text: (anchor.innerText || anchor.getAttribute("aria-label") || anchor.getAttribute("title") || "").trim(),
                href: anchor.href
            }))
            .filter(link => link.href);

        return {
            url: location.href,
            title: document.title,
            text: document.body?.innerText || "",
            links
        };
    });

    const emailSources = [
        pageData.text,
        ...pageData.links.map(link => {
            let href = link.href;
            try { href = decodeURIComponent(href); } catch {}
            return `${link.text} ${href}`;
        })
    ];

    const emailCandidates = normalizeEmails(emailSources.flatMap(extractEmailsFromText));

    return {
        requestedUrl: url,
        url: pageData.url,
        title: pageData.title,
        text: pageData.text,
        links: pageData.links,
        emailCandidates,
        scrapedAt: new Date().toISOString()
    };
};
