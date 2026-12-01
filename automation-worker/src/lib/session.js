import UserAutomation from "../models/userAutomationData.js";
import log from "./logger.js";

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
    log("SESSION ERROR", "Could not update browser session", {
        userId,
        error: error.message
    });
});
