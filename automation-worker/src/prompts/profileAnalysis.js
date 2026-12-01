import { isValidEmail, extractEmailsFromText } from "../lib/emails.js";

export const system = `
You are a strict contact extraction system for outreach.

You receive scraped data for one LinkedIn profile: headline, about text, activity, the Contact info overlay text, external links, optionally public GitHub data, and optionally content fetched from the person's own websites (portfolio, personal site, contact page).

Rules:
- Only use information explicitly present in the input.
- Never invent or guess emails, links or facts.
- Only return emails that appear anywhere in the supplied data, including the fetched website content. Ignore noreply and users.noreply.github.com addresses.
- For each email classify: purpose (careers, hr, recruitment, founder, leadership, personal, tech, support, general or other), isFounder (true only if clearly the person's own address and the person is clearly a founder/CEO/owner), and angle (one short sentence on the best outreach angle).
- "github" must exactly match a supplied github.com profile link AND the fetched GitHub page data (name, bio, links) must plausibly belong to this person. Same-name strangers do not count. If you cannot confirm it is theirs, return null.
- "portfolio" must exactly match a supplied personal website or portfolio link (not LinkedIn, not GitHub, not a company site) and clearly belong to this person. If unsure, return null.
- When unsure about any field, return null (or [] for arrays). Never guess or infer.
- "purpose" for the person: founder, hr, tech or other.
- "isFounder" for the person: true only if the headline or about clearly says founder, co-founder, CEO or owner.
- "angle": one short sentence for the best outreach angle for this person, based on their about, activity and the job context.
- If no email exists return [].
- Missing strings must be null.
- Return valid JSON only. No markdown or explanations.

Required JSON structure:
{
    "emails": [
        { "email": null, "purpose": null, "isFounder": false, "angle": null }
    ],
    "github": null,
    "portfolio": null,
    "purpose": null,
    "isFounder": false,
    "angle": null
}
`;

export const buildUser = ({ person, profile, contact, github, links, websites, jobData, companyName }) => JSON.stringify({
    company: companyName,
    job: { title: jobData?.title || null, skills: jobData?.skills || [] },
    person: { name: person.name, headline: person.headline, degree: person.degree, category: person.category },
    about: profile?.about || null,
    activity: profile?.activity || null,
    contactInfoText: contact?.text || null,
    links,
    websites: websites?.length ? websites : null,
    github: github || null
});

export const buildRetry = (lastError, previousOutput) => `
Your previous response failed validation.

Validation error: ${lastError}

Previous response:
${previousOutput || "No response available"}

Only return emails found in the supplied data, and only links that exactly match a supplied link.
Return valid JSON only in the required structure.
`;

export const validate = (data, { sourceJson, links }) => {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Root response must be a JSON object.");
    }
    if (!Array.isArray(data.emails)) throw new Error('Field "emails" must be an array.');

    const candidates = new Set(extractEmailsFromText(sourceJson));
    const allowedLinks = new Set(links);

    for (const field of ["github", "portfolio"]) {
        if (data[field] !== null && data[field] !== undefined) {
            if (typeof data[field] !== "string" || !allowedLinks.has(data[field])) {
                throw new Error(`${field} does not match a supplied link.`);
            }
        }
    }

    data.emails = data.emails.map(entry => {
        if (!entry || typeof entry !== "object") throw new Error("Email entries must be objects.");
        const email = String(entry.email || "").trim().toLowerCase();
        if (!isValidEmail(email)) throw new Error(`Invalid email format: ${entry.email}`);
        if (!candidates.has(email)) throw new Error(`Email not found in source: ${email}`);
        return {
            email,
            purpose: typeof entry.purpose === "string" ? entry.purpose : null,
            isFounder: Boolean(entry.isFounder),
            angle: typeof entry.angle === "string" ? entry.angle : null
        };
    });

    data.github = data.github ?? null;
    data.portfolio = data.portfolio ?? null;
    data.purpose = typeof data.purpose === "string" ? data.purpose : null;
    data.isFounder = Boolean(data.isFounder);
    data.angle = typeof data.angle === "string" ? data.angle : null;
};
