const experienceMap = {
    internship: "1",
    entry: "2",
    "entry level": "2",
    associate: "3",
    mid: "4",
    senior: "4",
    director: "5",
    executive: "6"
};

const employmentMap = {
    "Full-time": "F",
    "Part-time": "P",
    Contract: "C",
    Internship: "I",
    Temporary: "T"
};

export const buildSearchUrl = (preferences, start = 0) => {
    const preference = preferences?.[0];
    const params = new URLSearchParams();

    const keywords = [...new Set([
        ...(preference?.role || []),
        ...(preference?.keywords || [])
    ].filter(Boolean))];

    params.set("keywords", keywords.join(" ") || "generic ai");
    params.set("sortBy", "DD");
    params.set("f_TPR", "r604800");

    if (preference?.locations?.length) params.set("location", preference.locations[0]);
    if (preference?.remote) params.set("f_WT", "2");

    const experience = experienceMap[String(preference?.experience || "any").toLowerCase().trim()];
    if (experience) params.set("f_E", experience);

    const employmentTypes = (preference?.employmentType || [])
        .map(type => employmentMap[type])
        .filter(Boolean);

    if (employmentTypes.length) params.set("f_JT", employmentTypes.join(","));
    if (start > 0) params.set("start", String(start));

    return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
};
