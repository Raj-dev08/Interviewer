import OpenAI from "openai";

export const openai = new OpenAI({
    apiKey: process.env.AI_API_KEY,
    baseURL: process.env.AI_URL
});

export const AI_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

export const parseAIJson = (content) => {
    if (!content) throw new Error("AI returned an empty response.");

    const cleaned = content
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

    return JSON.parse(cleaned);
};
