import mongoose from "mongoose";

const socialOutreachSchema = new mongoose.Schema(
    {
        platform: {
            type: String,
            required: true,
            default: "LinkedIn"
        },
        username: {
            type: String,
            required: true
        },
        name: {
            type: String,
            default: null
        },
        headline: {
            type: String,
            default: null
        },
        canMessage: {
            type: Boolean,
            default: false
        },
        email: {
            type: [String],
        },
        purpose: {
            type: String,
            default: null
        },
        isFounder: {
            type: Boolean,
            default: false
        },
        angle: {
            type: String,
            default: null
        },
        company: {
            type: String,
            default: null
        },
        jobId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Job",
            default: null
        }
    }
);
const SocialOutreach = mongoose.model("SocialOutreach", socialOutreachSchema);
export default SocialOutreach;