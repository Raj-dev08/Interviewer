export const system = "Identify official company websites using only supplied links. Never invent URLs. Return valid JSON.";

export const buildUser = ({ aboutData, companyName, links }) => `
Identify the official website of this company using its LinkedIn About page.

Company:
${companyName || "Unknown"}

About page content:
${aboutData.text.slice(0, 18000)}

Available links:
${JSON.stringify(links)}

Rules:
- Identify the company's official website.
- Prefer the company's own domain.
- Do not select social media profiles, directories, job portals, news sites or unrelated links.
- Only select an exact href from the supplied links.
- Never construct or guess a URL.
- Return null if no clear official website exists.

Return JSON only:
{
    "website": null
}
`;

// Expected output: { "website": "<exact href from links>" | null }
