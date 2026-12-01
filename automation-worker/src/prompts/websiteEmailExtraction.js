import { isValidEmail } from "../lib/emails.js";

export const system = "Extract only source-backed company contact emails. Never invent addresses. Return valid JSON.";

export const buildUser = ({ pageData, batch, batchNumber, totalBatches, jobData, candidates }) => `
You are extracting genuine company contact emails from an official company website.

Company:
${jobData?.company || "Unknown"}

Job title:
${jobData?.title || "Unknown"}

Website:
${pageData.url}

Page title:
${pageData.title}

This is batch ${batchNumber} of ${totalBatches}.
Batches are ordered from the bottom of the page towards the top.

Website content:
${batch}

Available email candidates extracted from the ENTIRE page, including href attributes:
${JSON.stringify(candidates)}

Rules:
- Select emails that belong to the company or its official contact channels.
- Prefer careers, recruitment, HR, hiring, contact, support and general business emails.
- Use surrounding content to determine relevance.
- Do not invent or guess email addresses.
- Only return exact addresses from the supplied candidates.
- For each email, classify it: purpose (careers, hr, recruitment, founder, leadership, support, sales, general or other), isFounder (true only if it clearly belongs to a founder/CEO/owner), and angle (one short sentence on the best outreach angle for that address).
- Ignore unrelated personal emails where possible.
- If no relevant emails exist in this batch, return [].

Return JSON only:
{
    "emails": [
        {
            "email": null,
            "purpose": null,
            "isFounder": false,
            "angle": null
        }
    ]
}
`;

export const validate = (data, { candidates }) => {
    if (!Array.isArray(data?.emails)) throw new Error("AI response does not contain an emails array.");

    data.emails = data.emails.map(entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error("Email entries must be objects.");
        }

        const email = String(entry.email || "").trim().toLowerCase();

        if (!isValidEmail(email)) throw new Error(`Invalid email format: ${entry.email}`);
        if (!candidates.has(email)) throw new Error(`Email not found in source: ${email}`);

        return {
            email,
            purpose: entry.purpose ?? null,
            isFounder: Boolean(entry.isFounder),
            angle: entry.angle ?? null
        };
    });
};
