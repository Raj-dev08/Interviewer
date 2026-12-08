import { openai, AI_MODEL } from "./ai.js";
import { log } from "./logger.js";

export const askMiniAI = async (system, user) => {
    try {
        const messages = [
            { role: "system", content: system },
            { role: "user", content: user }
        ];

        const decision = await openai.chat.completions.create({
            model: AI_MODEL,
            messages,
            temperature: 0.1
        });

        return decision.choices[0]?.message?.content?.trim() || null;
    } catch (error) {
        log.error("aiService.askMiniAI", error);
        return null;
    }
};