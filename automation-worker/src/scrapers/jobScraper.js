import { extractJobWithAI } from "../services/ai.service.js";
import log from "../lib/logger.js";

// JOB PAGE EXTRACTION

const extractJobPageData = async (page) => page.evaluate(() => {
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

// SINGLE JOB SCRAPER

export const scrapeJob = async (page, jobUrl) => {
    const startedAt = Date.now();

    try {
        log("JOB", "Opening job page", { jobUrl });

        await page.goto(jobUrl, {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(4000);

        const pageData = await extractJobPageData(page);
        if (!pageData.pageText?.trim()) throw new Error("No visible job page text found.");

        const jobData = await extractJobWithAI(pageData);
        const jobId = jobUrl.match(/\/jobs\/view\/(\d+)/)?.[1];
        if (!jobId) throw new Error("Could not extract job ID from URL.");

        const result = {
            jobId,
            jobUrl,
            companyUrl: jobData.companyUrl,
            data: jobData,
            scrapedAt: new Date().toISOString()
        };

        log("JOB", "Job scraping completed", {
            jobId,
            title: jobData.title,
            company: jobData.company,
            companyUrl: jobData.companyUrl,
            durationMs: Date.now() - startedAt
        });

        return result;
    } catch (error) {
        log("JOB ERROR", "Job scraping failed", {
            jobUrl,
            error: error.message,
            durationMs: Date.now() - startedAt
        });
        return null;
    }
};
