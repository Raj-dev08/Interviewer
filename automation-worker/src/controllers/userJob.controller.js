
// User job listing and scrape-enqueue HTTP handlers.
import mongoose from "mongoose";
import UserJob from "../models/userJob.model.js";
import Job from "../models/job.model.js";
import { jobQueue } from "../lib/job.queue.js";
import { agentQueue } from "../lib/agent.queue.js";
import { Queue } from "bullmq";
import { redis } from "../lib/redis.js";
import { log } from "../lib/logger.js";
import fs from "fs";
import path from "path";

const PROFILES_BASE = path.resolve(process.cwd(), "browser-profiles");

const discoveryQueue = new Queue("discovery", { connection: redis });

const getProfileDir = (userId) =>
    path.join(PROFILES_BASE, `user_${String(userId)}`);

const allowedStatuses = [
    "saved",
    "reviewing",
    "applied",
    "interviewing",
    "rejected",
    "offer",
    "archived"
];


// Get current user's jobs
export const getUserJobs = async (req, res) => {
    try {
        const userId = req.authenticatedUserId;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "Unauthorized"
            });
        }

        const { status, page = 1, limit = 20 } = req.query;

        const pageNumber = Math.max(1, Number(page) || 1);
        const limitNumber = Math.min(100, Math.max(1, Number(limit) || 20));

        const filter = { userId };

        if (status) {
            if (!allowedStatuses.includes(status)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid status"
                });
            }

            filter.status = status;
        }

        const [jobs, total] = await Promise.all([
            UserJob.find(filter)
                .populate("jobId")
                .sort({ updatedAt: -1 })
                .skip((pageNumber - 1) * limitNumber)
                .limit(limitNumber),

            UserJob.countDocuments(filter)
        ]);

        return res.json({
            success: true,
            data: jobs,
            pagination: {
                total,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(total / limitNumber)
            }
        });
    } catch (error) {
        log.error("userJobController.getUserJobs", error, { userId: req.authenticatedUserId });

        return res.status(500).json({
            success: false,
            message: "Failed to get user jobs"
        });
    }
};


export const scrapeJobs = async (req, res) => {
    try {
        const userId = req.authenticatedUserId;

        if (!userId) {
            return res.status(401).json({ success: false, message: "Unautorized"})
        }

        // LinkedIn job queue paused for isolated YC + free discovery testing:
        const profilePath = getProfileDir(userId);
        if (!fs.existsSync(profilePath)) {
            return res.status(404).json({ success: false, message: "Chrome profile not found. Please connect LinkedIn first."});
        }
        await jobQueue.add("ScrapeJobs", { userId });

        const queued = await discoveryQueue.add("DiscoverAll", { userId: String(userId) }, {
            attempts: 2,
            backoff: { type: "exponential", delay: 15000 }
        });

        await agentQueue.add("ScrapeFreeJobs", { userId: String(userId) });

        return res.status(200).json({
            success: true,
            message: "Discovery job scraping queued Successfully",
            jobId: queued.id
        });
    } catch (error) {
        log.error("userJobController.scrapeJobs", error, { userId: req.authenticatedUserId });

        return res.status(500).json({
            success: false,
            message: "Failed to get user jobs"
        });
    }
}