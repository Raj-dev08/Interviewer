// Connects Mongoose to the MongoDB database.
import mongoose from "mongoose";
import { log } from "./logger.js";

// Let operations wait through reconnects instead of failing after the 10s default.
mongoose.set("bufferTimeoutMS", 60000);

export const connectDB = async () => {
    mongoose.connection.on("connected", () => log.info("db.connected"));
    mongoose.connection.on("disconnected", () => log.warn("db.disconnected"));
    mongoose.connection.on("reconnected", () => log.info("db.reconnected"));
    mongoose.connection.on("error", (error) => log.error("db.error", error));

    try {
        await mongoose.connect(process.env.MONGODB_URI, {
            serverSelectionTimeoutMS: 30000
        });
    } catch (error) {
        log.error("db.connectDB", error);
        throw error;
    }
};
