// LinkedIn login browser session lifecycle HTTP handlers.
import UserAutomation from "../models/userAutomationData.js";
import { log } from "../lib/logger.js";
import {
  launchProfile,
  profileExists,
  checkLinkedInLogin,
  waitForLoginState,
  saveStorageState
} from "../lib/linkedinBrowser.js";

/*
  FLOW
  - No saved login  -> Connect opens a browser, user logs in by hand.
  - Login detected  -> (auto on status poll, or via Confirm) we verify it,
                       save status = "connected" and CLOSE the browser.
  - Profile already logged in -> Connect verifies it and closes immediately.

  "connected" therefore means: a valid LinkedIn session is saved in the
  profile and NO browser is holding it, so the scraper worker can use it.
*/

const sessions = new Map();   // userId -> { context, closing, finalizing }
const launching = new Map();  // userId -> Promise<session> (stops double-click double-launch)

export const isBrowserOpen = (userId) => sessions.has(String(userId));

const updateBrowserStatus = async (userId, status, extra = {}) => {
  await UserAutomation.updateOne(
    { userId },
    { $set: { "browserSession.status": status, ...extra } }
  );
};

const describeError = (error) =>
  /ProcessSingleton|user data directory|already running|in use/i.test(error.message)
    ? "Browser profile is in use (is a scrape running or another browser open?)"
    : error.message;

const getOrLaunchSession = (userId) => {
  const key = String(userId);
  const existing = sessions.get(key);
  if (existing) return Promise.resolve(existing);

  if (!launching.has(key)) {
    const promise = (async () => {
      const context = await launchProfile(userId);
      const session = { context, closing: false, finalizing: null };
      sessions.set(key, session);

      context.on("close", () => {
        if (sessions.get(key) === session) sessions.delete(key);
        if (session.closing) return; // we closed it ourselves, status handled by caller

        // User closed the window manually before login was finalized.
        updateBrowserStatus(userId, "closed", {
          "browserSession.lastDisconnectedAt": new Date()
        }).catch((error) => log.error("browserController.onClose", error, { userId }));
      });

      return session;
    })().finally(() => launching.delete(key));

    launching.set(key, promise);
  }

  return launching.get(key);
};

const getPage = async (session) =>
  session.context.pages().find((page) => !page.isClosed()) || session.context.newPage();

const closeSession = async (userId) => {
  const key = String(userId);
  const session = sessions.get(key);
  if (!session) return;

  session.closing = true;
  sessions.delete(key);

  await session.context.close().catch((error) =>
    log.error("browserController.closeSession", error, { userId })
  );
};

// Login verified -> flush profile to disk by closing the browser -> mark connected.
const finalizeLogin = (userId, session) => {
  if (!session.finalizing) {
    session.finalizing = (async () => {
      // let LinkedIn finish setting cookies after the redirect
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const storageState = await session.context.storageState().catch(() => null);
      if (storageState) saveStorageState(userId, storageState);
      await closeSession(userId);
      await updateBrowserStatus(userId, "connected", {
        "browserSession.userConfirmedLogin": true,
        "browserSession.lastConnectedAt": new Date(),
        "browserSession.lastError": null
      });
    })();
  }
  return session.finalizing;
};

// Shared by "Connect" and "Confirm".
const runConnectFlow = async (userId) => {
  const wasOpen = isBrowserOpen(userId);

  if (!wasOpen) {
    await updateBrowserStatus(userId, "opening", {
      "browserSession.lastError": null,
      "browserSession.userConfirmedLogin": false
    });
  }

  const session = await getOrLaunchSession(userId);

  try {
    const page = await getPage(session);

    if (wasOpen) {
      // don't navigate - the user may be mid-login
      await page.bringToFront().catch(() => {});
    } else {
      await page.goto("https://www.linkedin.com/feed/", {
        waitUntil: "domcontentloaded",
        timeout: 60000
      });
    }

    const status = await waitForLoginState(page, wasOpen ? 2 : 5);

    if (status === "connected") {
      await finalizeLogin(userId, session);
      return { status: "connected", browserOpen: false };
    }

    await updateBrowserStatus(userId, status, {
      "browserSession.userConfirmedLogin": false
    });

    return { status, browserOpen: true };
  } catch (error) {
    await closeSession(userId);
    throw error;
  }
};

const failWith = async (res, userId, label, error) => {
  log.error(`browserController.${label}`, error, { userId });

  await updateBrowserStatus(userId, "error", {
    "browserSession.lastError": error.message
  }).catch((statusError) => log.error("browserController.failWith", statusError, { userId }));

  return res.status(500).json({ success: false, message: describeError(error) });
};

const unauthorized = (res) =>
  res.status(401).json({ success: false, message: "No logged in user" });

export const openBrowser = async (req, res) => {
  const userId = req.authenticatedUserId;
  if (!userId) return unauthorized(res);

  try {
    await UserAutomation.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    const data = await runConnectFlow(userId);

    return res.status(201).json({
      success: true,
      message:
        data.status === "connected"
          ? "LinkedIn session is valid. Browser closed."
          : "Browser opened. Log in manually - it closes by itself once login is detected.",
      data
    });
  } catch (error) {
    return failWith(res, userId, "Open error", error);
  }
};

// Polled by the frontend.
export const getBrowserStatus = async (req, res) => {
  const userId = req.authenticatedUserId;
  if (!userId) return unauthorized(res);

  try {
    const session = sessions.get(String(userId));

    if (session) {
      if (session.finalizing) {
        await session.finalizing.catch((error) =>
          log.error("browserController.getBrowserStatus", error, { userId })
        );
        return res.json({ success: true, data: { status: "connected", browserOpen: false } });
      }

      const page = session.context.pages().find((p) => !p.isClosed());

      if (page) {
        const status = await checkLinkedInLogin(page);

        // Logged in -> verify done, close the browser automatically.
        if (status === "connected") {
          await finalizeLogin(userId, session);
          return res.json({ success: true, data: { status: "connected", browserOpen: false } });
        }

        await updateBrowserStatus(userId, status);
        return res.json({ success: true, data: { status, browserOpen: true } });
      }

      await closeSession(userId); // all tabs gone, drop the stale session
    }

    const doc = await UserAutomation.findOne({ userId }).select("browserSession");
    const saved = doc?.browserSession;
    const hasProfile = profileExists(userId);

    const connected =
      hasProfile && saved?.userConfirmedLogin === true && saved?.status === "connected";

    return res.json({
      success: true,
      data: {
        status: connected ? "connected" : "closed",
        browserOpen: false,
        profileExists: hasProfile,
        browserSession: saved ?? null
      }
    });
  } catch (error) {
    return failWith(res, userId, "Status error", error);
  }
};

// "Confirm" button: re-check now. Works whether the browser is open or not.
export const confirmBrowserLogin = async (req, res) => {
  const userId = req.authenticatedUserId;
  if (!userId) return unauthorized(res);

  try {
    const data = await runConnectFlow(userId);

    if (data.status !== "connected") {
      return res.status(400).json({
        success: false,
        message:
          data.status === "verification_required"
            ? "LinkedIn requires additional verification. Finish it in the browser window."
            : "LinkedIn login was not detected. Please log in first.",
        data
      });
    }

    return res.json({
      success: true,
      message: "LinkedIn account connected successfully",
      data
    });
  } catch (error) {
    return failWith(res, userId, "Confirmation error", error);
  }
};

// "Disconnect": close any open browser and mark unconfirmed.
// The profile folder is kept, so Connect later re-verifies it instantly.
export const closeBrowser = async (req, res) => {
  const userId = req.authenticatedUserId;
  if (!userId) return unauthorized(res);

  try {
    await closeSession(userId);

    await updateBrowserStatus(userId, "closed", {
      "browserSession.userConfirmedLogin": false,
      "browserSession.lastDisconnectedAt": new Date()
    });

    return res.json({ success: true, message: "Browser closed" });
  } catch (error) {
    log.error("browserController.closeBrowser", error, { userId });
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Don't leave orphan Chromium windows holding the profile lock.
const shutdown = async () => {
  await Promise.all([...sessions.keys()].map((key) => closeSession(key)));
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);