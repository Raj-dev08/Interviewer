import { SEARCH_PAGE_SIZE } from "../lib/config.js";
import log from "../lib/logger.js";

// CLICK-BASED JOB DISCOVERY

export const findJobIds = async (page, limit = 4, skip = 0, searchUrl) => {
    const collected = new Set();

    const initialOffset = Math.floor(skip / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE;
    let pageOffset = initialOffset;
    let skipOnFirstPage = skip % SEARCH_PAGE_SIZE;

    const getPageUrl = (offset) => {
        const url = new URL(searchUrl);
        url.searchParams.delete("currentJobId");

        if (offset > 0) url.searchParams.set("start", String(offset));
        else url.searchParams.delete("start");

        return url.toString();
    };

    const getClickTargets = async () => {
        return page.evaluate(() => {
            const isVisible = element => {
                const rect = element.getBoundingClientRect();
                const style = window.getComputedStyle(element);
                return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
            };

            const isPostedLabel = element => {
                const text = (element.innerText || "").replace(/\s+/g, " ").trim();
                return /^(?:Posted|Reposted)\s+/i.test(text);
            };

            const allElements = [...document.querySelectorAll("body *")];
            const matchingElements = allElements.filter(element => isVisible(element) && isPostedLabel(element));

            const targets = matchingElements.filter(element => {
                return ![...element.children].some(child => isPostedLabel(child));
            });

            return targets.map((element, index) => {
                const rect = element.getBoundingClientRect();
                return {
                    index,
                    text: (element.innerText || "").replace(/\s+/g, " ").trim(),
                    x: Math.round(rect.x),
                    y: Math.round(rect.y),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height)
                };
            });
        });
    };

    const clickTarget = async (index) => {
        return page.evaluate((targetIndex) => {
            const isVisible = element => {
                const rect = element.getBoundingClientRect();
                const style = window.getComputedStyle(element);
                return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
            };

            const isPostedLabel = element => {
                const text = (element.innerText || "").replace(/\s+/g, " ").trim();
                return /^(?:Posted|Reposted)\s+/i.test(text);
            };

            const allElements = [...document.querySelectorAll("body *")];
            const matchingElements = allElements.filter(element => isVisible(element) && isPostedLabel(element));

            const targets = matchingElements.filter(element => {
                return ![...element.children].some(child => isPostedLabel(child));
            });

            const target = targets[targetIndex];
            if (!target) return false;

            target.scrollIntoView({ behavior: "instant", block: "center" });
            target.click();

            return true;
        }, index);
    };

    await page.goto(getPageUrl(pageOffset), {
        waitUntil: "domcontentloaded",
        timeout: 60000
    });

    await page.waitForTimeout(3500);

    while (collected.size < limit) {
        const targets = await getClickTargets();

        log("JOB SEARCH", "Rendered click targets found", {
            pageOffset,
            targets: targets.length,
            collected: collected.size,
            target: limit
        });

        if (!targets.length) {
            log("JOB SEARCH", "No Posted/Reposted click targets found", {
                pageOffset,
                url: page.url(),
                title: await page.title()
            });
            break;
        }

        const targetsToProcess = targets.slice(skipOnFirstPage);
        skipOnFirstPage = 0;

        log("JOB SEARCH", "Processing result targets", {
            pageOffset,
            skippedOnPage: targets.length - targetsToProcess.length,
            processing: targetsToProcess.length
        });

        for (const target of targetsToProcess) {
            if (collected.size >= limit) break;

            try {
                const previousJobId = await page.evaluate(() =>
                    new URL(window.location.href).searchParams.get("currentJobId")
                );

                log("JOB CLICK", "Clicking rendered result element", {
                    label: target.text,
                    index: target.index,
                    position: { x: target.x, y: target.y }
                });

                const clicked = await clickTarget(target.index);

                if (!clicked) {
                    log("JOB CLICK ERROR", "Target disappeared before click", {
                        index: target.index,
                        label: target.text
                    });
                    continue;
                }

                let selectedJobId = null;

                for (let attempt = 0; attempt < 8; attempt++) {
                    await page.waitForTimeout(500);
                    selectedJobId = await page.evaluate(() =>
                        new URL(window.location.href).searchParams.get("currentJobId")
                    );
                    if (selectedJobId && selectedJobId !== previousJobId) break;
                }

                if (!selectedJobId) {
                    log("JOB CLICK ERROR", "No currentJobId after click", {
                        label: target.text,
                        url: page.url()
                    });
                    continue;
                }

                if (selectedJobId === previousJobId) {
                    log("JOB CLICK", "Click did not change selected job", {
                        label: target.text,
                        currentJobId: selectedJobId
                    });
                    continue;
                }

                if (collected.has(selectedJobId)) {
                    log("JOB CLICK", "Duplicate selection ignored", { jobId: selectedJobId });
                    continue;
                }

                collected.add(selectedJobId);

                log("JOB CLICK", "Job selected successfully", {
                    label: target.text,
                    jobId: selectedJobId,
                    collected: collected.size,
                    url: page.url()
                });
            } catch (error) {
                log("JOB CLICK ERROR", "Failed to click result", {
                    label: target.text,
                    error: error.message
                });
            }
        }

        if (collected.size >= limit) break;

        pageOffset += SEARCH_PAGE_SIZE;

        log("JOB SEARCH", "Moving to next search page", {
            pageOffset,
            collected: collected.size
        });

        await page.goto(getPageUrl(pageOffset), {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(3500);
    }

    const result = [...collected].slice(0, limit);

    log("JOB SEARCH", "Job discovery completed", {
        skipped: skip,
        requested: limit,
        found: result.length,
        ids: result
    });

    return result;
};
