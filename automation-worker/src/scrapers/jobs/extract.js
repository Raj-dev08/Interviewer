// Scrapes one LinkedIn job page and extracts structured job fields via AI.
import { extractJobWithAI } from "../../services/ai.service.js";
import { log } from "../../lib/logger.js";
import { saveErrorSnapshot } from "../../lib/errorSnapshot.js";

const extractJobPageData = (page) => page.evaluate(() => {
    const links = [...document.querySelectorAll("a[href]")]
        .map(anchor => ({ text: anchor.innerText.trim(), href: anchor.href }))
        .filter(link => link.href);

    const main = document.querySelector("main");
    const pageText = main?.innerText || document.body.innerText;
    const companyLinks = links.filter(link => link.href.includes("linkedin.com/company/"));

    return {
        pageTitle: document.title,
        jobUrl: location.href,
        pageText,
        links,
        companyLinks
    };
});

export const scrapeJob = async (page, jobUrl) => {
    try {
        await page.goto(jobUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(4000);

        const pageData = await extractJobPageData(page);
        if (!pageData.pageText?.trim()) throw new Error("No visible job page text found.");

        const jobData = await extractJobWithAI(pageData);
        const jobId = jobUrl.match(/\/jobs\/view\/(\d+)/)?.[1];
        if (!jobId) throw new Error("Could not extract job ID from URL.");

        return {
            jobId,
            jobUrl,
            companyUrl: jobData.companyUrl,
            data: jobData
        };
    } catch (error) {
        log.error("jobs.scrapeJob", error, { url: jobUrl });
        await saveErrorSnapshot("jobs.scrapeJob", page, error);
        return null;
    }
};
