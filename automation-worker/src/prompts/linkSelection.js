export const system = "Choose useful company contact pages. Never invent URLs. Return valid JSON.";

export const buildUser = ({ pageData, companyName, jobData, uniqueCandidates }) => `
You are deciding which pages of a company's official website are worth visiting to discover useful company contact emails.

Company:
${companyName || "Unknown"}

Job title:
${jobData?.title || "Unknown"}

Current page:
${pageData.url}

Current page title:
${pageData.title}

Current page content:
${pageData.text.slice(0, 12000)}

Available links:
${JSON.stringify(uniqueCandidates)}

Select pages likely to contain company contact emails.

Prioritize:
- Contact and contact-us pages
- Careers, jobs, recruitment and hiring pages
- About and company information pages
- Team and leadership pages
- HR and recruitment pages
- Support and customer service pages
- Press and media contact pages
- Locations and office pages

Avoid:
- Blog articles and news posts
- Product pages
- Documentation
- Login, signup and account pages
- Shopping/cart/checkout pages
- Privacy policy and terms pages
- Social media links
- External websites
- Duplicate or irrelevant pages
- Investor relations and investor pages
- Company directories and unrelated company listings

Only select exact URLs from the supplied links.
Select at most 5 links.
Return an empty array if nothing is useful.

Return JSON only:
{
    "urls": []
}
`;

// Expected output: { "urls": ["<exact href>", ...] } — at most 5 URLs
