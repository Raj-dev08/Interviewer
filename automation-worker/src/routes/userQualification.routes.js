import { Router } from "express";
import { getQualificationProfile, updateQualificationProfile } from "../controllers/userQualification.controller.js";

const router = Router();

router.get("/", getQualificationProfile);
router.patch("/", updateQualificationProfile);

export default router;