import { Router } from "express";
import { getUserJobs, scrapeJobs } from "../controllers/userJob.controller.js";

const router = Router();

router.get("/", getUserJobs)
router.post("/scrape", scrapeJobs)

export default router;