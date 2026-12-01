import { isValidEmail, extractEmailsFromText } from "../lib/emails.js";

export const stringFields = [
    "title", "company", "companyUrl", "jobUrl", "location",
    "workplaceType", "employmentType", "experience", "salary",
    "postedDate", "applicantInfo", "description"
];

export const arrayFields = [
    "responsibilities", "requirements", "bonusQualifications", "skills"
];

export const system = `
You are a strict job listing data extraction system.

Extract job information from the provided LinkedIn page data.

Rules:
- Only use information explicitly present in the input.
- Never invent or guess information.
- Ignore navigation, advertisements, recommendations and unrelated jobs.
- Extract the complete job description.
- Extract responsibilities, requirements, bonus qualifications and skills.
- Only return emails present in the supplied page data.
- For each email, classify it: purpose (careers, hr, recruitment, founder, leadership, support, sales, general or other), isFounder (true only if it clearly belongs to a founder/CEO/owner), and angle (one short sentence on the best outreach angle for that address).
- Extract the company's LinkedIn URL from companyLinks.
- companyUrl MUST exactly match the supplied href.
- Never construct, modify or invent companyUrl.
- If no company link exists, return null.
- If no relevant email exists, return [].
- Missing string fields must be null.
- Missing array fields must be [].
- Return valid JSON only. No markdown or explanations.

Required JSON structure:
{
    "title": null,
    "company": null,
    "companyUrl": null,
    "jobUrl": null,
    "location": null,
    "workplaceType": null,
    "employmentType": null,
    "experience": null,
    "salary": null,
    "postedDate": null,
    "applicantInfo": null,
    "emails": [
        {
            "email": null,
            "purpose": null,
            "isFounder": false,
            "angle": null
        }
    ],
    "description": null,
    "responsibilities": [],
    "requirements": [],
    "bonusQualifications": [],
    "skills": []
}
`;

export const buildUser = (pageData) => JSON.stringify(pageData);

export const buildRetry = (lastError, previousOutput) => `
Your previous response failed validation.

Validation error: ${lastError}

Previous response:
${previousOutput || "No response available"}

Correct the response using the original page data.
Return valid JSON only.
Include every required field.
Use null for missing strings and [] for missing arrays.
Do not invent information or add extra fields.
`;

export const validate = (data, { pageData }) => {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Root response must be a JSON object.");
    }

    const expectedFields = [...stringFields, "emails", ...arrayFields];
    const missing = expectedFields.filter(field => !(field in data));
    const unexpected = Object.keys(data).filter(field => !expectedFields.includes(field));

    if (missing.length) throw new Error(`Missing fields: ${missing.join(", ")}`);
    if (unexpected.length) throw new Error(`Unexpected fields: ${unexpected.join(", ")}`);

    for (const field of stringFields) {
        if (data[field] !== null && typeof data[field] !== "string") {
            throw new Error(`Invalid string field: ${field}`);
        }
    }

    for (const field of arrayFields) {
        if (!Array.isArray(data[field])) throw new Error(`Field "${field}" must be an array.`);
        if (!data[field].every(item => typeof item === "string")) {
            throw new Error(`Field "${field}" contains non-string values.`);
        }
    }

    const companyHrefs = (pageData.companyLinks || []).map(link => link.href);

    if (data.companyUrl !== null && !companyHrefs.includes(data.companyUrl)) {
        throw new Error("companyUrl does not match a supplied company link.");
    }

    if (data.jobUrl !== null && data.jobUrl !== pageData.jobUrl) {
        throw new Error("jobUrl does not match the scraped URL.");
    }

    if (!Array.isArray(data.emails)) throw new Error("Field \"emails\" must be an array.");

    const emailCandidates = new Set(extractEmailsFromText(JSON.stringify(pageData)));

    data.emails = data.emails.map(entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error("Email entries must be objects.");
        }

        const email = String(entry.email || "").trim().toLowerCase();

        if (!isValidEmail(email)) throw new Error(`Invalid email format: ${entry.email}`);
        if (!emailCandidates.has(email)) throw new Error(`Email not found in source: ${email}`);
        if (entry.purpose !== null && entry.purpose !== undefined && typeof entry.purpose !== "string") {
            throw new Error("Email purpose must be a string or null.");
        }
        if (entry.angle !== null && entry.angle !== undefined && typeof entry.angle !== "string") {
            throw new Error("Email angle must be a string or null.");
        }

        return {
            email,
            purpose: entry.purpose ?? null,
            isFounder: Boolean(entry.isFounder),
            angle: entry.angle ?? null
        };
    });
};
