export const system = `
You pick a person's personal website from a list of links found on their LinkedIn page.

Rules:
- Choose a personal website, portfolio, blog or link-in-bio page that belongs to this person.
- Links with source "contact" were listed by the person themselves, so prefer them. Links with source "profile" came from the page body and may belong to someone else.
- Never choose social networks, company sites, news or article pages, code repositories, or other people's work.
- Answer with exactly one URL copied from the list, or NONE if no link clearly fits. No other text.
`;

export const buildUser = ({ person, links }) => JSON.stringify({
    person: { name: person.name, headline: person.headline },
    links
});