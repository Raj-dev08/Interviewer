export const isLinkedInCompanyUrl = (value) => {
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase();

        return (
            (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) &&
            /^\/company\/[^/]+/.test(url.pathname)
        );
    } catch {
        return false;
    }
};

export const normalizeLinkedInCompanyUrl = (value) => {
    try {
        const url = new URL(value);
        const hostname = url.hostname.toLowerCase();

        if (hostname !== "linkedin.com" && !hostname.endsWith(".linkedin.com")) return null;

        const match = url.pathname.match(/^\/company\/([^/]+)/);

        return match ? `https://www.linkedin.com/company/${match[1]}/` : null;
    } catch {
        return null;
    }
};

export const getLinkedInAboutUrl = (companyUrl) => {
    const canonicalUrl = normalizeLinkedInCompanyUrl(companyUrl);
    return canonicalUrl ? `${canonicalUrl}about/` : null;
};

export const normalizeWebsiteUrl = (value) => {
    if (!value) return null;

    try {
        const url = new URL(value);
        if (!["http:", "https:"].includes(url.protocol)) return null;

        const hostname = url.hostname.toLowerCase();

        if (
            hostname === "localhost" ||
            hostname.endsWith(".local") ||
            hostname === "127.0.0.1" ||
            hostname === "0.0.0.0" ||
            hostname === "::1"
        ) return null;

        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
};

export const getHostname = (value) => {
    try {
        return new URL(value).hostname.toLowerCase();
    } catch {
        return null;
    }
};

const getRootHostname = (hostname) => {
    if (!hostname) return null;
    return hostname.replace(/^www\./i, "");
};

export const isSameWebsiteDomain = (candidateUrl, rootHostname) => {
    const candidateHostname = getHostname(candidateUrl);
    if (!candidateHostname || !rootHostname) return false;

    const candidateRoot = getRootHostname(candidateHostname);
    const websiteRoot = getRootHostname(rootHostname);

    return candidateRoot === websiteRoot || candidateRoot.endsWith(`.${websiteRoot}`);
};

export const normalizePageUrl = (value) => {
    const normalized = normalizeWebsiteUrl(value);
    if (!normalized) return null;

    try {
        const url = new URL(normalized);

        const trackingParams = [
            "utm_source", "utm_medium", "utm_campaign", "utm_term",
            "utm_content", "fbclid", "gclid"
        ];

        for (const param of trackingParams) url.searchParams.delete(param);

        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
};
