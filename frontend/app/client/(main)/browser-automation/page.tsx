
"use client";

import { useEffect } from "react";
import Link from "next/link";
import {
  BriefcaseBusiness, UserRound, FileText,
  Search, Loader2, ExternalLink
} from "lucide-react";

import { useAutomationStore } from "@/store/useAutomation";

const BROWSER_OPEN_STATES = [
  "opening",
  "waiting_for_login",
  "verification_required",
];

export default function BrowserAutomationPage() {
  const {
    profile,
    browserStatus,
    loading,
    connecting,
    scraping,
    fetchAutomationData,
    connectLinkedIn,
    refreshBrowserStatus,
    confirmLinkedInLogin,
    closeBrowser,
    scrapeJobs,
  } = useAutomationStore();

  const status = browserStatus || "closed";
  const connected = status === "connected";
  const browserOpen = BROWSER_OPEN_STATES.includes(status);
  const linkedin = profile?.linkedinProfile;

  useEffect(() => {
    fetchAutomationData();
    refreshBrowserStatus();
  }, [fetchAutomationData, refreshBrowserStatus]);

  useEffect(() => {
    if (!browserOpen) return;

    const interval = setInterval(refreshBrowserStatus, 3000);
    return () => clearInterval(interval);
  }, [browserOpen, refreshBrowserStatus]);

  useEffect(() => {
    if (connected) fetchAutomationData(true);
  }, [connected, fetchAutomationData]);

  return (
    <main className="min-h-screen bg-zinc-950 p-6 text-white">
      <div className="mx-auto max-w-3xl space-y-6">
        <header>
          <p className="text-sm text-indigo-400">Automation</p>
          <h1 className="text-2xl font-bold">LinkedIn job automation</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Connect your LinkedIn account and manage your automated job search.
          </p>
        </header>

        <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-semibold">LinkedIn account</h2>
              <p className="mt-1 text-sm text-zinc-400">
                Status:{" "}
                <span className={connected ? "text-emerald-400" : "text-amber-400"}>
                  {status.replaceAll("_", " ")}
                </span>
              </p>
            </div>

            {connected && (
              <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs text-emerald-400">
                Connected
              </span>
            )}
          </div>

          {loading ? (
            <p className="mt-5 text-sm text-zinc-400">Loading account...</p>
          ) : connected ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-lg bg-zinc-800/60 p-4">
                {linkedin?.pictureUrl && (
                  <img
                    src={linkedin.pictureUrl}
                    alt="LinkedIn profile"
                    className="mb-3 h-14 w-14 rounded-full object-cover"
                  />
                )}

                <p className="font-medium">
                  {linkedin?.name || "LinkedIn account connected"}
                </p>

                {linkedin?.headline && (
                  <p className="mt-1 text-sm text-zinc-400">{linkedin.headline}</p>
                )}

                {linkedin?.location && (
                  <p className="mt-1 text-sm text-zinc-500">{linkedin.location}</p>
                )}

                {linkedin?.profileUrl && (
                  <a
                    href={linkedin.profileUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 inline-flex items-center gap-2 text-sm text-indigo-400 hover:text-indigo-300"
                  >
                    View LinkedIn profile <ExternalLink size={13} />
                  </a>
                )}

                <p className="mt-3 text-sm text-zinc-400">
                  Session saved and verified. The login browser is closed, so scraping can use it.
                </p>
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  onClick={scrapeJobs}
                  disabled={scraping}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium hover:bg-indigo-500 disabled:opacity-50"
                >
                  {scraping ? "Starting scraper..." : "Run job scraping"}
                </button>

                <button
                  onClick={closeBrowser}
                  className="rounded-lg border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800"
                >
                  Disconnect
                </button>
              </div>
            </div>
          ) : browserOpen ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-4">
                <h3 className="font-medium text-amber-300">
                  {status === "verification_required" ? "LinkedIn verification" : "LinkedIn login"}
                </h3>

                <p className="mt-1 text-sm text-zinc-400">
                  {status === "verification_required"
                    ? "LinkedIn is asking for a security check. Finish it in the browser window."
                    : "Log in to LinkedIn in the browser window. It closes automatically once your login is detected."}
                </p>
              </div>

              <div className="flex flex-wrap gap-3">
                <button
                  onClick={confirmLinkedInLogin}
                  disabled={connecting}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm hover:bg-indigo-500 disabled:opacity-50"
                >
                  {connecting ? "Checking LinkedIn..." : "I've logged in, check now"}
                </button>

                <button
                  onClick={closeBrowser}
                  className="rounded-lg border border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-800"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              <p className="text-sm text-zinc-400">
                Your LinkedIn account isn't connected. Open the login browser and sign in.
              </p>

              <button
                onClick={connectLinkedIn}
                disabled={connecting}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium hover:bg-indigo-500 disabled:opacity-50"
              >
                {connecting ? "Opening browser..." : "Connect LinkedIn"}
              </button>
            </div>
          )}
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <Link
            href="browser-automation/qualification"
            className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600"
          >
            <UserRound size={20} className="text-indigo-400" />
            <h2 className="mt-3 font-semibold">Qualification profile</h2>
            <p className="mt-2 text-sm text-zinc-400">
              Manage skills, experience, education and professional links.
            </p>
            <span className="mt-4 inline-block text-sm text-indigo-400">
              Manage profile →
            </span>
          </Link>

          <Link
            href="browser-automation/preferences"
            className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600"
          >
            <Search size={20} className="text-indigo-400" />
            <h2 className="mt-3 font-semibold">Job preferences</h2>
            <p className="mt-2 text-sm text-zinc-400">
              Configure roles, keywords, locations and job filters.
            </p>
            <span className="mt-4 inline-block text-sm text-indigo-400">
              Edit preferences →
            </span>
          </Link>

          <Link
            href="browser-automation/jobs"
            className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600"
          >
            <BriefcaseBusiness size={20} className="text-indigo-400" />
            <h2 className="mt-3 font-semibold">Scraped jobs</h2>
            <p className="mt-2 text-sm text-zinc-400">
              View collected jobs and explore available opportunities.
            </p>
            <span className="mt-4 inline-block text-sm text-indigo-400">
              View jobs →
            </span>
          </Link>

          <Link
            href="browser-automation/profile"
            className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 transition hover:border-zinc-600"
          >
            <FileText size={20} className="text-indigo-400" />
            <h2 className="mt-3 font-semibold">Automation profile</h2>
            <p className="mt-2 text-sm text-zinc-400">
              View your automation account details and connection information.
            </p>
            <span className="mt-4 inline-block text-sm text-indigo-400">
              View details →
            </span>
          </Link>
        </section>
      </div>
    </main>
  );
}
