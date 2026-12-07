// Connects Mongoose to the MongoDB database.
import mongoose from "mongoose";
import { log } from "./logger.js";

export const connectDB = async () => {
    try {
        await mongoose.connect(process.env.MONGODB_URI);
    } catch (error) {
        log.error("db.connectDB", error);
        throw error;
    }
};
