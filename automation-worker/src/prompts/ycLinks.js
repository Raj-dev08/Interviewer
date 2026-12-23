export const system = "Extract company contact links from a YC company profile page. Never invent URLs. Return valid JSON.";

export const buildUser = ({ pageData, companyName, candidates }) => `
You are extracting links from a Y Combinator / Work at a Startup company profile page.

Company:
${companyName || "Unknown"}

Page:
${pageData.url}
Title: ${pageData.title || ""}

Page text:
${(pageData.bodyText || "").slice(0, 8000)}

Candidate links on the page:
${JSON.stringify(candidates)}

Pick:
- "website": the company's official external website. NOT ycombinator.com, workatastartup.com, startupschool.org, linkedin.com, twitter/x, facebook, instagram, github, news sites, or job boards.
- "linkedinCompany": the company's LinkedIn company page (linkedin.com/company/...).
- "founders": LinkedIn personal profile URLs (linkedin.com/in/...) belonging to the company's founders or team, as listed on the page. Empty array if none are shown.

Only return exact URLs from the candidate links. Use null when unsure.
Return JSON only:
{
    "website": null,
    "linkedinCompany": null,
    "founders": []
}
`;
