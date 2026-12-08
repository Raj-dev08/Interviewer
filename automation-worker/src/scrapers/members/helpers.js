// Shared text and link helpers for LinkedIn member scraping.
import { normalizeWebsiteUrl } from "../../lib/urls.js";

export const GITHUB_RE = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/?$/i;

const LINKEDIN_HOST = /(^|\.)linkedin\.com$/i;

export const clip = (text, limit) => (text || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit) || null;

export const usernameOf = (url) => {
    try { return new URL(url).pathname.split("/").filter(Boolean).pop() || null; }
    catch { return null; }
};

// Unique http(s) links with LinkedIn thrown away (mailto: and invalid urls drop out too).
export const externalLinks = (hrefs = []) => [...new Set(
    hrefs
        .map(normalizeWebsiteUrl)
        .filter(url => url && !LINKEDIN_HOST.test(new URL(url).hostname))
)];