import mongoose from "mongoose";

const emailOutreachSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true
        },
        name: {
            type: String,
            default: null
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
const EmailOutreach = mongoose.model("EmailOutreach", emailOutreachSchema);
export default EmailOutreach;