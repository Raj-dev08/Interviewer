// User qualification profile HTTP handlers.
import UserQualification from "../models/userQualification.js";
import { log } from "../lib/logger.js";

export const getQualificationProfile = async (req, res) => {
    try {
        const userId = req.authenticatedUserId;
        if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

        const profile = await UserQualification.findOneAndUpdate(
            { userId },
            { $setOnInsert: { userId } },
            { new: true, upsert: true, setDefaultsOnInsert: true }
        );

        return res.json({ success: true, data: profile });
    } catch (error) {
        log.error("userQualificationController.getQualificationProfile", error, { userId: req.authenticatedUserId });
        return res.status(500).json({ success: false, message: "Failed to get qualification profile" });
    }
};

export const updateQualificationProfile = async (req, res) => {
    try {
        const userId = req.authenticatedUserId;
        if (!userId) return res.status(401).json({ success: false, message: "Unauthorized" });

        const { skills, summary, links, experience, education, preferences } = req.body;
        const updates = {};

        if (skills !== undefined) {
            if (!Array.isArray(skills) || !skills.every(s => typeof s === "string")) return res.status(400).json({ success: false, message: "Skills must be an array of strings" });
            updates.skills = skills;
        }

        if (summary !== undefined) {
            if (typeof summary !== "string") return res.status(400).json({ success: false, message: "Summary must be a string" });
            updates.summary = summary;
        }

        if (links !== undefined) {
            if (!Array.isArray(links) || !links.every(l => l && typeof l.linkName === "string" && typeof l.link === "string")) return res.status(400).json({ success: false, message: "Invalid links format" });
            updates.links = links;
        }

        if (experience !== undefined) {
            if (!Array.isArray(experience)) return res.status(400).json({ success: false, message: "Experience must be an array" });
            updates.experience = experience;
        }

        if (education !== undefined) {
            if (!Array.isArray(education)) return res.status(400).json({ success: false, message: "Education must be an array" });
            updates.education = education;
        }

        if (preferences !== undefined) {
            if (!preferences || typeof preferences !== "object" || Array.isArray(preferences)) return res.status(400).json({ success: false, message: "Invalid preferences format" });
            updates.preferences = preferences;
        }

        const profile = await UserQualification.findOneAndUpdate(
            { userId },
            { $set: updates, $setOnInsert: { userId } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return res.json({ success: true, data: profile });
    } catch (error) {
        log.error("userQualificationController.updateQualificationProfile", error, { userId: req.authenticatedUserId });
        return res.status(500).json({ success: false, message: "Failed to update qualification profile" });
    }
};