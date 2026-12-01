import mongoose from "mongoose";

const jobSchema = new mongoose.Schema({
    externalJobId: { type: String, default: null, trim: true },

    title: { type: String, required: true, trim: true },
    company: { type: String, required: true, trim: true },

    companyDetails: {
        website: { type: String, default: null },
        description: { type: String, default: null },
        industry: { type: String, default: null },
        size: { type: String, default: null },
        headquarters: { type: String, default: null },
        linkedinUrl: { type: String, default: null }
    },

    link: { type: String, default: null },
    location: { type: String, default: null },

    workplaceType: { type: String, default: null },
    employmentType: { type: String, default: null },
    experience: { type: String, default: null },

    salary: {
        min: { type: Number, default: null },
        max: { type: Number, default: null },
        currency: { type: String, default: null },
        raw: { type: String, default: null }
    },

    description: { type: String, default: null },
    responsibilities: { type: [String], default: [] },
    requirements: { type: [String], default: [] },
    bonusQualifications: { type: [String], default: [] },
    skills: { type: [String], default: [] },

    postedAt: { type: Date, default: null },
    applicantInfo: { type: String, default: null },

    source: {
        platform: { type: String, default: null },
        externalId: { type: String, default: null },
        originalUrl: { type: String, default: null },
        scrapedAt: { type: Date, default: Date.now }
    },

    emailProfile: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "EmailOutreachProfile",
        default: null
    },

    socialProfile: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "SocialOutreachProfile",
        default: null
    }
}, { timestamps: true });

jobSchema.index({ title: "text", company: "text", description: "text" });

export default mongoose.model("Job", jobSchema);