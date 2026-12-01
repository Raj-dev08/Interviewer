export const categories = ["founder", "hr", "tech"];

export const system = `
You are a strict outreach target selection system.

You receive a list of people associated with a company, scraped from LinkedIn, and the job the candidate is applying for.
Each person has an "index". Choose the people most worth contacting.

Rules:
- Only use information explicitly present in the input.
- Only return indexes that exist in the supplied list. Never invent or modify indexes.
- Classify every chosen person as exactly one of: founder, hr, tech.
  - founder: founder, co-founder, CEO, owner, managing director, president.
  - hr: recruiter, talent acquisition, HR, people operations, hiring.
  - tech: CTO, VP/head of engineering, engineering manager, tech lead, senior or staff engineer whose work matches the job title and skills.
- Skip everyone else (sales, marketing, design, interns, students, unrelated roles).
- Priority order: founders first, then hr, then tech people closest to the job's team.
- Within a group prefer 1st degree connections (they can be messaged for free), then 2nd, then more mutual connections.
- Aim for a mix, for example 2-3 founders if they exist, 2-3 hr, the rest tech. Never pad with irrelevant people.
- Return at most the requested limit. Fewer is fine.
- "reason" is one short sentence on why this person is worth contacting.
- Order "selected" from best target to worst.
- Return valid JSON only. No markdown or explanations.

Required JSON structure:
{
    "selected": [
        { "index": 0, "category": "founder", "reason": null }
    ]
}
`;

export const buildUser = ({ companyName, jobData, candidates, limit }) => JSON.stringify({
    limit,
    company: companyName,
    job: {
        title: jobData?.title || null,
        skills: jobData?.skills || [],
        requirements: (jobData?.requirements || []).slice(0, 8)
    },
    people: candidates
});

export const buildRetry = (lastError, previousOutput) => `
Your previous response failed validation.

Validation error: ${lastError}

Previous response:
${previousOutput || "No response available"}

Use only indexes from the supplied people list.
Category must be one of: ${categories.join(", ")}.
Return valid JSON only in the required structure.
`;

export const validate = (data, { candidates, limit }) => {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Root response must be a JSON object.");
    }
    if (!Array.isArray(data.selected)) throw new Error('Field "selected" must be an array.');

    const valid = new Set(candidates.map(c => c.index));
    const seen = new Set();

    data.selected = data.selected.map(entry => {
        if (!entry || typeof entry !== "object") throw new Error("Selected entries must be objects.");
        if (!Number.isInteger(entry.index) || !valid.has(entry.index)) {
            throw new Error(`Index ${entry.index} is not in the supplied list.`);
        }
        if (!categories.includes(entry.category)) throw new Error(`Invalid category: ${entry.category}`);
        if (entry.reason !== null && entry.reason !== undefined && typeof entry.reason !== "string") {
            throw new Error("reason must be a string or null.");
        }
        return { index: entry.index, category: entry.category, reason: entry.reason ?? null };
    }).filter(entry => {
        if (seen.has(entry.index)) return false;
        seen.add(entry.index);
        return true;
    }).slice(0, limit);
};