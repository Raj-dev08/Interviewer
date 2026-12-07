// Marks a user's LinkedIn browser session as disconnected with an error reason.
import UserAutomation from "../models/userAutomationData.js";
import { log } from "./logger.js";

export const markSessionInvalid = (userId, reason) => UserAutomation.updateOne(
    { userId },
    {
        $set: {
            "browserSession.status": "closed",
            "browserSession.userConfirmedLogin": false,
            "browserSession.lastDisconnectedAt": new Date(),
            "browserSession.lastError": reason
        }
    }
).catch(error => {
    log.error("session.markSessionInvalid", error, { userId });
});
