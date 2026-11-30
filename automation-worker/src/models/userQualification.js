import mongoose from "mongoose";

const userQualificationSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            unique: true,
            index: true
        },

        skills: {
            type: [String],
            default: []
        },

        summary: {
            type: String,
            default: ""
        },

        links: [
            {
                linkName: {
                    type: String,
                    trim: true
                },
                link: {
                    type: String,
                    trim: true
                }
            }
        ],

        experience: [
            {
                company: String,
                role: String,
                description: String,
                startDate: Date,
                endDate: Date,
                isCurrent: {
                    type: Boolean,
                    default: false
                }
            }
        ],

        education: [
            {
                institution: String,
                degree: String,
                field: String,
                startDate: Date,
                endDate: Date
            }
        ],

        preferences: {
            jobTypes: {
                type: [String],
                default: ["Full-time", "Internship"]
            },
            locations: {
                type: [String],
                default: []
            },
            remoteOnly: {
                type: Boolean,
                default: false
            },
            expectedSalary: {
                min: Number,
                max: Number,
                currency: {
                    type: String,
                    default: "INR"
                }
            }
        }
    },
    {
        timestamps: true
    }
);

const UserQualification = mongoose.model(
    "UserQualification",
    userQualificationSchema
);

export default UserQualification;