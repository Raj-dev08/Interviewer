// Autonomous AI browser test: probes free job APIs, picks a real job,
// then hands the browser to mini AI to find the hiring company (site, emails, LinkedIn).
// Run: node test-yc.js [job-url-or-company]   Ctrl+C to close.
import "dotenv/config";
import fs from "fs";
import { launchProfile } from "./src/lib/linkedinBrowser.js";
import { askMiniAI } from "./src/lib/mini.ai.js";

const USER_ID = "6a0355976a7c6e3ea026cfe9";
const MAX_STEPS = 30;

// ---- Free job API probe ----
const FREE_APIS = [
    ["remotive", "https://remotive.com/api/remote-jobs?category=software-dev", j => ({ title: j.title, company: j.company_name, url: j.url })],
    ["arbeitnow", "https://www.arbeitnow.com/api/job-board-api", j => ({ title: j.title, company: j.company_name, url: j.url || `https://www.arbeitnow.com/view/${j.slug}` })],
    ["jobicy", "https://jobicy.com/api/v2/remote-jobs?count=10", j => ({ title: j.jobTitle, company: j.companyName, url: j.url })],
    ["himalayas", "https://himalayas.app/jobs/api?limit=10", j => ({ title: j.title, company: j.companyName, url: j.applicationLink || j.url || null })]
];

const fetchJson = async (url, timeoutMs = 20000) => {
    const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
        signal: AbortSignal.timeout(timeoutMs)
    });
    const text = await res.text();
    try { return { status: res.status, json: JSON.parse(text) }; }
    catch { return { status: res.status, json: null, raw: text.slice(0, 500) }; }
};

const probeFreeApis = async () => {
    fs.mkdirSync("debug", { recursive: true });
    const jobCandidates = [];

    await Promise.all(FREE_APIS.map(async ([name, url, map]) => {
        try {
            const { status, json, raw } = await fetchJson(url);
            fs.writeFileSync(`debug/freeapi-${name}.json`, JSON.stringify(json ?? raw, null, 2));

            const keys = json && typeof json === "object" ? Object.keys(json) : [];
            const listKey = keys.find(k => Array.isArray(json[k]));
            const items = listKey ? json[listKey] : [];
            console.log(`=== ${name} === ${status} | ${items.length} jobs | keys: ${keys.join(", ")}`);

            for (const j of items.slice(0, 10)) {
                const mapped = map(j);
                if (mapped?.url) jobCandidates.push({ source: name, ...mapped });
            }
        } catch (error) {
            console.log(`=== ${name} === FAILED: ${error.message}`);
        }
    }));

    return jobCandidates;
};

// ---- Autonomous AI browser ----
const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const SKIP_DOMAINS = /linkedin\.com|workatastartup\.com|ycombinator\.com|google\.|googleapis|gstatic|schema\.org|w3\.org|facebook\.com|twitter\.com|x\.com|instagram\.|youtube\.com|tiktok\.|crunchbase\.com/i;

const found = {
    emails: new Set(),
    linkedinCompany: new Set(),
    linkedinPeople: new Set(),
    external: new Set()
};

const harvest = (data) => {
    for (const m of (data.text.match(EMAIL_RE) || [])) found.emails.add(m.toLowerCase());
    for (const href of data.links) {
        const clean = href.split("?")[0].replace(/\/+$/, "");
        if (/linkedin\.com\/company\//i.test(clean)) found.linkedinCompany.add(clean);
        else if (/linkedin\.com\/in\//i.test(clean)) found.linkedinPeople.add(clean);
        else if (/^https?:/i.test(clean) && !SKIP_DOMAINS.test(clean)) found.external.add(clean);
    }
};

const readPage = (page) => page.evaluate(() => {
    const text = (document.querySelector("main")?.innerText || document.body.innerText || "").slice(0, 4000);
    const links = [...new Set([...document.querySelectorAll("a[href]")].map(a => a.href).filter(Boolean))].slice(0, 200);
    return { url: location.href, title: document.title, text, links };
});

const ACTIONS_DOC = `You are driving a real browser. Reply with ONLY JSON action objects - you may emit MULTIPLE objects, one per line, and they run in order:
{"action":"goto","url":"https://..."}
{"action":"search","query":"..."}        (Google search)
{"action":"click","text":"..."}          (click element containing this text - buttons/links allowed)
{"action":"click","selector":"css"}     (click by CSS selector instead)
{"action":"scroll"}
{"action":"back"}
{"action":"done","summary":"..."}        (goal reached or impossible)

RULES: you MAY click any button or link (Message, Connect, tabs, nav) - just NEVER submit forms, never log in, never pay. Prefer the company's own site (contact/careers/about) for emails. Use Google search freely to find the company site or LinkedIn page.`;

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
            await page.goBack({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
            break;
        case "done":
            return "done";
        default:
            return "unknown";
    }
    return "ok";
};

const runAgent = async (page, job) => {
    const startUrl = job.url || `https://www.google.com/search?q=${encodeURIComponent(`${job.title} ${job.company}`)}`;
    await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(2000);

    const goal = `JOB POSTING: "${job.title}" at "${job.company}" (source: ${job.source || "?"}).\nFind THE COMPANY behind this job: official website, contact emails, LinkedIn company page (/company/), and founder LinkedIn profiles (/in/). The job board page itself may not have them - navigate to the company's own site or search Google. Emails like sales@/support@/founder names count. Keep going until you have website + emails + LinkedIn company, or you've exhausted reasonable paths.`;

    for (let step = 1; step <= MAX_STEPS; step++) {
        const data = await readPage(page).catch(() => null);
        if (!data) { console.log(`[step ${step}] page unreadable`); break; }
        harvest(data);

        const state = {
            step, maxSteps: MAX_STEPS,
            url: data.url,
            title: data.title,
            pageText: data.text,
            links: data.links.slice(0, 40),
            foundSoFar: {
                emails: [...found.emails],
                linkedinCompany: [...found.linkedinCompany],
                linkedinPeople: [...found.linkedinPeople].slice(0, 10),
                external: [...found.external].slice(0, 15)
            }
        };

        const raw = await askMiniAI(
            `You are a web browsing agent driving a real browser. ${ACTIONS_DOC}`,
            `${goal}\n\nCurrent page state:\n${JSON.stringify(state, null, 2)}`
        );
        console.log(`\n[step ${step}] AI:\n${raw}`);

        const actions = parseActions(raw);
        if (!actions.length) { console.log("[agent] no valid action, stopping"); break; }

        let finished = false;
        for (const action of actions) {
            if (action.action === "done") {
                console.log(`[agent] done: ${action.summary || ""}`);
                finished = true;
                break;
            }
            try {
                const result = await runAction(page, action);
                console.log(`  -> ${action.action} ${action.url || action.query || action.text || action.selector || ""} (${result})`);
            } catch (error) {
                console.log(`  -> ${action.action} FAILED: ${error.message.split("\n")[0]}`);
            }
            await page.waitForTimeout(1200 + Math.random() * 1200);
        }
        if (finished) break;
    }

    const result = {
        job,
        emails: [...found.emails],
        linkedinCompany: [...found.linkedinCompany],
        linkedinPeople: [...found.linkedinPeople],
        external: [...found.external]
    };
    fs.writeFileSync("debug/autonomous-result.json", JSON.stringify(result, null, 2));
    console.log("\n=== FINAL ===");
    console.log(JSON.stringify(result, null, 2));
};

const jobCandidates = await probeFreeApis();

// Pick the job: argv override, else first candidate with a URL.
const override = process.argv[2];
const job = override
    ? { title: override, company: "", url: /^https?:/i.test(override) ? override : null, source: "manual" }
    : jobCandidates[0];

if (!job) {
    console.log("No job candidates found - pass a URL or company name as arg.");
    process.exit(1);
}
console.log(`\nJob: ${job.title} @ ${job.company} (${job.source})\nStart: ${job.url}`);

const context = await launchProfile(USER_ID, { width: 1366, height: 900 });
const page = context.pages()[0] || await context.newPage();

await runAgent(page, job);

console.log("\nDone. Browser stays open - Ctrl+C to close.");
process.on("SIGINT", async () => {
    await context.close().catch(() => {});
    process.exit(0);
});
await new Promise(() => {});
