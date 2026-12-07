const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export const isValidEmail = email =>
    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);

export const extractEmailsFromText = (value = "") => {
    const normalized = String(value)
        .replace(/\s*(?:\[at\]|\(at\)|\{at\})\s*/gi, "@")
        .replace(/\s+at\s+/gi, "@")
        .replace(/\s*(?:\[dot\]|\(dot\)|\{dot\})\s*/gi, ".")
        .replace(/\s+dot\s+/gi, ".");

    const matches = normalized.match(EMAIL_REGEX) || [];

    return [...new Set(
        matches
            .map(email => email.trim().toLowerCase().replace(/[.,;:)]+$/, ""))
            .filter(isValidEmail)
    )];
};

export const normalizeEmails = (emails = []) => [
    ...new Set(
        emails
            .map(email => String(email).trim().toLowerCase())
            .filter(isValidEmail)
    )
];

// Email entries carry outreach context:
// { email, purpose, isFounder, angle, source }

const createEmailEntry = (email, fields = {}) => ({
    email: String(email).trim().toLowerCase(),
    name: fields.name ?? null,
    purpose: fields.purpose ?? null,
    isFounder: Boolean(fields.isFounder),
    angle: fields.angle ?? null,
    company: fields.company ?? null,
    source: fields.source ?? null
});

export const normalizeEmailEntries = (entries = []) => {
    const map = new Map();

    for (const item of entries) {
        const raw = typeof item === "string" ? item : item?.email;
        const email = String(raw || "").trim().toLowerCase();
        if (!isValidEmail(email)) continue;

        const fields = item && typeof item === "object" ? item : {};
        const incoming = createEmailEntry(email, fields);
        const existing = map.get(email);

        if (!existing) {
            map.set(email, incoming);
            continue;
        }

        map.set(email, {
            email,
            name: existing.name || incoming.name,
            purpose: existing.purpose || incoming.purpose,
            isFounder: existing.isFounder || incoming.isFounder,
            angle: existing.angle || incoming.angle,
            company: existing.company || incoming.company,
            source: incoming.source || existing.source
        });
    }

    return [...map.values()];
};
