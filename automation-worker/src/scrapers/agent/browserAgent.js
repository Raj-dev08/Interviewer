// Autonomous browser agent: AI picks actions (goto/search/click/scroll/back/done)
// or invokes the real scrapers as tools (members, profile, linkedin company, website crawl).
// Lenient by design - any failure just ends the run with whatever was found.
import { askMiniAI } from "../../lib/mini.ai.js";
import { log } from "../../lib/logger.js";
import { scrapeAssociatedMembers } from "../members/index.js";
import { getAllInfo } from "../members/profile.js";
import { scrapeLinkedInCompany } from "../company/linkedin.js";
import { scrapeExternalCompanyWebsite } from "../company/website.js";

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SKIP_DOMAINS = /linkedin\.com|workatastartup\.com|ycombinator\.com|google\.|googleapis|gstatic|schema\.org|w3\.org|facebook\.com|twitter\.com|x\.com|instagram\.|youtube\.com|tiktok\.|crunchbase\.com|remotive\.com|jobicy\.com|arbeitnow\.com|himalayas\.app/i;

const usernameOf = (url) => url?.match(/\/in\/([^/?#]+)/)?.[1] || null;
const cleanUrl = (url) => (url || "").split("?")[0].replace(/\/+$/, "");

const ACTIONS_DOC = `You are driving a real browser. Reply with ONLY JSON action objects - you may emit MULTIPLE objects, one per line, and they run in order:
{"action":"goto","url":"https://..."}
{"action":"search","query":"..."}        (Google search)
{"action":"click","text":"..."}          (click element containing this text - buttons/links allowed)
{"action":"click","selector":"css"}     (click by CSS selector instead)
{"action":"scroll"}
{"action":"back"}
{"action":"tool_members","url":"https://www.linkedin.com/company/<slug>"}   (scrape that LinkedIn company's members - heavy but thorough)
{"action":"tool_profile","url":"https://www.linkedin.com/in/<slug>"}        (deep-scrape one LinkedIn profile: emails, links, message-ability)
{"action":"tool_linkedin_company","url":"https://www.linkedin.com/company/<slug>"} (company about/details/emails)
{"action":"tool_website","url":"https://..."}                              (crawl a company website for emails + LinkedIn links)
{"action":"done","summary":"..."}        (goal reached or impossible)

RULES: you MAY click any button or link (Message, Connect, tabs, nav) - just NEVER submit forms, never log in, never pay. TOOLS do the heavy scraping for you - prefer tool_website on the company site and tool_members on the LinkedIn company page once you have those URLs. Use Google search freely to find them. If a path fails twice, move on - partial data is fine.`;

const parseActions = (raw) => {
    const actions = [];
    for (const m of (raw || "").matchAll(/\{[^{}]*\}/g)) {
        try {
            const obj = JSON.parse(m[0]);
            if (obj && typeof obj.action === "string") actions.push(obj);
        } catch { }
    }
    return actions;
};

// Validate action params before touching the browser - junk actions get skipped.
const sanitizeAction = (action) => {
    if (!action || typeof action !== "object") return null;
    switch (action.action) {
        case "goto":
        case "tool_members":
        case "tool_profile":
        case "tool_linkedin_company":
        case "tool_website":
            return /^https?:\/\//i.test(action.url || "") ? { action: action.action, url: action.url } : null;
        case "search":
            return action.query ? { action: "search", query: String(action.query).slice(0, 300) } : null;
        case "click":
            if (action.selector) return { action: "click", selector: String(action.selector).slice(0, 300) };
            return action.text ? { action: "click", text: String(action.text).slice(0, 120) } : null;
        case "scroll":
            return { action: "scroll" };
        case "back":
            return { action: "back" };
        case "done":
            return { action: "done", summary: String(action.summary || "").slice(0, 300) };
        default:
            return null;
    }
};

const readPage = (page) => page.evaluate(() => {
    const text = (document.querySelector("main")?.innerText || document.body.innerText || "").slice(0, 4000);
    const links = [...new Set([...document.querySelectorAll("a[href]")].map(a => a.href).filter(Boolean))].slice(0, 200);

    // LinkedIn profile cards: /in/ anchors with nearby card text as name/headline hint.
    const profiles = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="linkedin.com/in/"]')) {
        const href = a.href.split("?")[0].replace(/\/+$/, "");
        if (seen.has(href)) continue;
        seen.add(href);
        const card = a.closest("li") || a.closest("[role='listitem']") || a.parentElement?.parentElement;
        profiles.push({ url: href, text: ((card?.innerText || a.innerText || "")).replace(/\s+/g, " ").trim().slice(0, 200) });
        if (profiles.length >= 30) break;
    }

    return { url: location.href, title: document.title, text, links, profiles };
});

const createHarvest = () => {
    const found = {
        emails: new Set(),
        linkedinCompany: new Set(),
        linkedinPeople: new Set(),
        people: new Map(), // username -> { url, username, name, headline, canMessage, emails, isFounder, text }
        external: new Set(),
        website: null,
        about: null
    };

    const addEmail = (entry) => {
        const email = typeof entry === "string" ? entry : entry?.email;
        if (email) found.emails.add(String(email).toLowerCase());
    };

    const addLink = (href) => {
        const clean = cleanUrl(href);
        if (/linkedin\.com\/company\//i.test(clean)) found.linkedinCompany.add(clean);
        else if (/linkedin\.com\/in\//i.test(clean)) {
            found.linkedinPeople.add(clean);
            const username = usernameOf(clean);
            if (username && !found.people.has(username)) {
                found.people.set(username, { url: clean, username, text: "" });
            }
        } else if (/^https?:/i.test(clean) && !SKIP_DOMAINS.test(clean)) found.external.add(clean);
    };

    const mergePerson = (p) => {
        const url = cleanUrl(p.url);
        const username = p.username || usernameOf(url);
        if (!username) return;
        const existing = found.people.get(username) || { url, username };
        found.people.set(username, {
            ...existing,
            url: existing.url || url,
            name: p.name || existing.name || null,
            headline: p.headline || existing.headline || null,
            canMessage: p.canMessage ?? existing.canMessage ?? false,
            emails: [...new Set([...(existing.emails || []), ...(p.emails || []).map(e => typeof e === "string" ? e : e?.email).filter(Boolean)])],
            isFounder: Boolean(p.isFounder || existing.isFounder),
            text: existing.text || ""
        });
        found.linkedinPeople.add(url);
    };

    const harvest = (data) => {
        for (const m of (data.text.match(EMAIL_RE) || [])) addEmail(m);
        for (const href of data.links) addLink(href);

        for (const p of data.profiles || []) {
            const url = cleanUrl(p.url);
            const username = usernameOf(url);
            if (!username) continue;
            const existing = found.people.get(username);
            // Prefer entries that actually saw card text (name/headline) over bare links.
            if (!existing || (!existing.text && p.text)) {
                found.people.set(username, {
                    url, username,
                    name: null, headline: null, canMessage: false,
                    emails: existing?.emails || [], isFounder: existing?.isFounder || false,
                    text: p.text || ""
                });
            }
        }
    };

    const result = () => ({
        emails: [...found.emails],
        linkedinCompany: [...found.linkedinCompany],
        linkedinPeople: [...found.linkedinPeople],
        people: [...found.people.values()],
        external: [...found.external],
        website: found.website,
        about: found.about
    });

    return { found, harvest, result, addEmail, addLink, mergePerson };
};

const runAction = async (page, action) => {
    switch (action.action) {
        case "goto":
            await page.goto(action.url, { waitUntil: "domcontentloaded", timeout: 30000 });
            break;
        case "search":
            await page.goto(`https://www.google.com/search?q=${encodeURIComponent(action.query)}`, { waitUntil: "domcontentloaded", timeout: 30000 });
            break;
        case "click": {
            const loc = action.selector ? page.locator(action.selector).first() : page.getByText(action.text || "", { exact: false }).first();
            await loc.click({ timeout: 5000 });
            break;
        }
        case "scroll":
            await page.mouse.wheel(0, 1400);
            break;
        case "back":
            await page.goBack({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => { });
            break;
        default:
            return "unknown";
    }
    return "ok";
};

// Tool dispatch - runs the real scrapers on the agent's page and merges structured output.
const runTool = async (page, action, { goal, ctx }) => {
    const { found, addEmail, addLink, mergePerson } = ctx;

    switch (action.action) {
        case "tool_members": {
            const result = { data: { company: goal.company || action.url, title: goal.title } };
            const out = await scrapeAssociatedMembers(page, result, action.url, { skipDbLookup: true });
            for (const p of out?.people || []) mergePerson(p);
            for (const e of out?.data?.emails || []) addEmail(e);
            if (out?.companySize) found.companySize = out.companySize;
            return `members:${out?.people?.length ?? 0}`;
        }
        case "tool_profile": {
            const info = await getAllInfo(page, { url: action.url, name: "Unknown" });
            mergePerson({
                url: action.url,
                username: usernameOf(action.url),
                name: null,
                headline: info.profile?.about?.split("\n")[0]?.slice(0, 120) || null,
                canMessage: info.canMessage,
                emails: info.contact?.emails || [],
                isFounder: false
            });
            for (const e of info.contact?.emails || []) addEmail(e);
            for (const l of info.links || []) addLink(l.url || l);
            return "profile";
        }
        case "tool_linkedin_company": {
            const out = await scrapeLinkedInCompany(page, action.url, goal.company, { timeout: 45000, includeAboutDetails: true });
            for (const e of out?.emails || []) addEmail(e);
            if (out?.website) { found.website = out.website; addLink(out.website); }
            if (out?.aboutDetails?.text) found.about = out.aboutDetails.text.slice(0, 2000);
            return `linkedin_company:${out?.emails?.length ?? 0}emails`;
        }
        case "tool_website": {
            const result = { data: { company: goal.company, title: goal.title, emails: [] } };
            const out = await scrapeExternalCompanyWebsite(page, action.url, result, {
                maxPages: 4, maxDepth: 1, pageWait: 1200, trackMeta: true
            });
            for (const e of out?.data?.emails || []) addEmail(e);
            for (const u of out?.crawlMeta?.discoveredLinkedInUrls || []) addLink(u);
            if (out?.website) { found.website = out.website; addLink(out.website); }
            return `website:${out?.data?.emails?.length ?? 0}emails`;
        }
        default:
            return "unknown";
    }
};

// goal: { title, company, url, source } - a job posting to trace back to its company.
export const runBrowserAgent = async (page, goal, { maxSteps = 12 } = {}) => {
    const { found, harvest, result, addEmail, addLink, mergePerson } = createHarvest();
    const ctx = { found, addEmail, addLink, mergePerson };

    try {
        const startUrl = goal.url || `https://www.google.com/search?q=${encodeURIComponent(`${goal.title || ""} ${goal.company || ""}`.trim())}`;
        await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => { });
        await page.waitForTimeout(2000);

        const goalText = `JOB POSTING: "${goal.title || "?"}" at "${goal.company || "?"}" (source: ${goal.source || "?"}).\nFind THE COMPANY behind this job: official website, contact emails, LinkedIn company page (/company/), and key people - founders, engineers, recruiters, hiring managers (LinkedIn /in/ profiles or the company /people/ page). The job board itself may lack these - navigate to the company's own site or Google. Once you have the company website or LinkedIn company URL, PREFER the tool actions - they scrape thoroughly. Partial data is fine, keep going while paths look promising.`;

        for (let step = 1; step <= maxSteps; step++) {
            const data = await readPage(page).catch(() => null);
            if (!data) break;
            harvest(data);

            const state = {
                step, maxSteps,
                url: data.url,
                title: data.title,
                pageText: data.text,
                links: data.links.slice(0, 40),
                profiles: (data.profiles || []).slice(0, 15),
                foundSoFar: {
                    emails: result().emails.slice(0, 20),
                    website: found.website,
                    linkedinCompany: result().linkedinCompany,
                    linkedinPeople: result().linkedinPeople.slice(0, 15),
                    people: result().people.slice(0, 15),
                    external: result().external.slice(0, 15)
                }
            };

            const raw = await askMiniAI(
                `You are a web browsing agent driving a real browser. ${ACTIONS_DOC}`,
                `${goalText}\n\nCurrent page state:\n${JSON.stringify(state, null, 2)}`
            );
            log.info("agent.step", { step, maxSteps, url: data.url, ai: (raw || "").slice(0, 500) });

            const actions = parseActions(raw).map(sanitizeAction).filter(Boolean);
            if (!actions.length) break;

            let finished = false;
            for (const action of actions) {
                if (action.action === "done") { finished = true; break; }
                try {
                    const outcome = action.action.startsWith("tool_")
                        ? await runTool(page, action, { goal, ctx })
                        : await runAction(page, action);
                    log.info("agent.action", { step, action: action.action, outcome });
                    await page.waitForTimeout(1200 + Math.random() * 1200);
                } catch (error) {
                    log.warn("agent.action", { step, action: action.action, error: error.message.split("\n")[0] });
                }
                if (page.isClosed()) break;
            }
            if (finished || page.isClosed()) break;
        }
    } catch (error) {
        log.error("agent.run", error, { goal });
    }

    // Final harvest of whatever page we ended on.
    const finalData = await readPage(page).catch(() => null);
    if (finalData) harvest(finalData);

    return result();
};
