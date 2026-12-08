
"use client";

import { useEffect } from "react";
import Link from "next/link";
import {
  BriefcaseBusiness, UserRound, FileText, Search, ExternalLink, Activity,
  Clock3, CheckCircle2, XCircle, AlertCircle, RefreshCw, Loader2, Play,
  ChevronRight, LinkIcon
} from "lucide-react";

import { useAutomationStore } from "@/store/useAutomation";

const BROWSER_OPEN_STATES = ["opening", "waiting_for_login", "verification_required"];
const QUEUED_STATES = ["waiting", "delayed", "paused", "waiting-children"];

const formatDate = (timestamp?: number | null) => {
  if (!timestamp) return "Not started";
  return new Date(timestamp).toLocaleString("en-IN", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
  });
};

const getProgress = (progress: any) => {
  if (typeof progress === "number") return Math.max(0, Math.min(100, progress));
  if (typeof progress?.percentage === "number") return Math.max(0, Math.min(100, progress.percentage));
  return null;
};

const getStatusStyle = (state: string) => {
  switch (state) {
    case "completed": return "border-emerald-500/20 bg-emerald-500/10 text-emerald-400";
    case "failed": return "border-red-500/20 bg-red-500/10 text-red-400";
    case "active": return "border-indigo-500/20 bg-indigo-500/10 text-indigo-300";
    case "waiting":
    case "delayed":
    case "paused":
    case "waiting-children": return "border-amber-500/20 bg-amber-500/10 text-amber-300";
    default: return "border-zinc-700 bg-zinc-800 text-zinc-400";
  }
};

const getStatusIcon = (state: string) => {
  if (state === "completed") return CheckCircle2;
  if (state === "failed") return XCircle;
  if (state === "active") return Activity;
  if (QUEUED_STATES.includes(state)) return Clock3;
  return AlertCircle;
};

// Explicit inline styles ensure the filled portion remains visible.
function ProgressBar({ value, color = "#6366f1", height = "8px" }: { value: number; color?: string; height?: string }) {
  const percentage = Math.max(0, Math.min(100, value));

  return (
    <div className="w-full overflow-hidden rounded-full bg-zinc-800" style={{ height }}>
      <div
        className="rounded-full"
        style={{
          width: `${percentage}%`,
          minWidth: percentage > 0 ? "4px" : "0",
          height: "100%",
          backgroundColor: color,
          transition: "width 500ms ease"
        }}
      />
    </div>
  );
}

function QueueJobCard({ job }: { job: any }) {
  const progress = getProgress(job.progress);
  const StatusIcon = getStatusIcon(job.state);
  const progressData = typeof job.progress === "object" && job.progress !== null ? job.progress : null;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-5 transition hover:border-zinc-700">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-800">
              <StatusIcon size={17} className="text-zinc-300" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate font-medium text-zinc-100">{job.name || "Automation job"}</h3>
              <p className="mt-1 break-all text-xs text-zinc-500">ID: {job.id}</p>
            </div>
          </div>
        </div>
        <span className={`rounded-full border px-3 py-1.5 text-xs capitalize ${getStatusStyle(job.state)}`}>
          {job.state.replaceAll("-", " ")}
        </span>
      </div>

      {progress !== null && (
        <div className="mt-5">
          <div className="mb-2 flex justify-between text-xs">
            <span className="text-zinc-400">Progress</span>
            <span className="font-medium text-zinc-300">{progress}%</span>
          </div>

          <ProgressBar value={progress} />

          {progressData && (
            <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium capitalize text-indigo-300">
                  {progressData.stage?.replaceAll("_", " ") || "Processing"}
                </span>
                {progressData.currentJob && (
                  <span className="text-xs text-zinc-500">
                    Job {progressData.currentJob} of {progressData.total}
                  </span>
                )}
              </div>

              {progressData.message && <p className="mt-2 text-sm text-zinc-400">{progressData.message}</p>}

              {typeof progressData.jobProgress === "number" && (
                <>
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <span className="text-zinc-500">Current job progress</span>
                    <span className="text-zinc-300">{progressData.jobProgress}%</span>
                  </div>
                  <div className="mt-2">
                    <ProgressBar value={progressData.jobProgress} color="#818cf8" height="6px" />
                  </div>
                </>
              )}

              {typeof progressData.completedUnits === "number" && typeof progressData.totalUnits === "number" && (
                <p className="mt-3 text-xs text-zinc-500">
                  {progressData.completedUnits} of {progressData.totalUnits} tasks completed
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="mt-5 grid grid-cols-1 gap-4 border-t border-zinc-800 pt-4 sm:grid-cols-3">
        <div>
          <p className="text-xs text-zinc-600">Created</p>
          <p className="mt-1.5 text-sm text-zinc-400">{formatDate(job.createdAt)}</p>
        </div>
        <div>
          <p className="text-xs text-zinc-600">Started</p>
          <p className="mt-1.5 text-sm text-zinc-400">{formatDate(job.processedAt)}</p>
        </div>
        <div>
          <p className="text-xs text-zinc-600">Finished</p>
          <p className="mt-1.5 text-sm text-zinc-400">{formatDate(job.finishedAt)}</p>
        </div>
      </div>

      {job.error && (
        <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/5 p-4">
          <p className="text-xs font-semibold text-red-400">Failure reason</p>
          <p className="mt-2 break-words text-sm text-red-300/80">{job.error}</p>
        </div>
      )}
    </div>
  );
}

function SummaryCard({ label, value, icon: Icon, color }: {
  label: string;
  value: number;
  icon: any;
  color: string;
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">{label}</p>
        <Icon size={18} className={color} />
      </div>
      <p className={`mt-4 text-3xl font-semibold tracking-tight ${color}`}>{value}</p>
    </div>
  );
}

export default function BrowserAutomationPage() {
  const {
    profile, browserStatus, loading, connecting, scraping, queueJobs, loadingProgress,
    fetchAutomationData, connectLinkedIn, refreshBrowserStatus, confirmLinkedInLogin,
    closeBrowser, scrapeJobs, fetchJobsProgress
  } = useAutomationStore();

  const status = browserStatus || "closed";
  const connected = status === "connected";
  const browserOpen = BROWSER_OPEN_STATES.includes(status);
  const linkedin = profile?.linkedinProfile;

  const queuedJobs = queueJobs.filter(job => QUEUED_STATES.includes(job.state));
  const activeJobs = queueJobs.filter(job => job.state === "active");
  const completedJobs = queueJobs.filter(job => job.state === "completed");
  const failedJobs = queueJobs.filter(job => job.state === "failed");

  const hasPendingJobs = queuedJobs.length > 0 || activeJobs.length > 0;

  useEffect(() => {
    fetchAutomationData();
    refreshBrowserStatus();
    fetchJobsProgress();
  }, [fetchAutomationData, refreshBrowserStatus, fetchJobsProgress]);

  useEffect(() => {
    if (!browserOpen) return;
    const interval = setInterval(refreshBrowserStatus, 3000);
    return () => clearInterval(interval);
  }, [browserOpen, refreshBrowserStatus]);

  useEffect(() => {
    if (connected) fetchAutomationData(true);
  }, [connected, fetchAutomationData]);

  useEffect(() => {
    if (!hasPendingJobs) return;
    const interval = setInterval(() => fetchJobsProgress(true), 3000);
    return () => clearInterval(interval);
  }, [hasPendingJobs, fetchJobsProgress]);

  const scrapeDisabled = !connected || scraping || hasPendingJobs;

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-8 text-white sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-8">

        {/* Page header and primary action */}
        <header className="flex flex-col gap-6 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 sm:p-8 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-2xl">
            <div className="mb-3 flex items-center gap-2 text-sm font-medium text-indigo-400">
              <BriefcaseBusiness size={16} />
              Automation workspace
            </div>

            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">LinkedIn job automation</h1>

            <p className="mt-3 text-sm leading-relaxed text-zinc-400 sm:text-base">
              Search for relevant opportunities, collect job information, discover companies and monitor your automation runs.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-950 px-3 py-2 text-zinc-400">
                <span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : browserOpen ? "bg-amber-400" : "bg-zinc-500"}`} />
                LinkedIn: {status.replaceAll("_", " ")}
              </span>

              {hasPendingJobs && (
                <span className="inline-flex items-center gap-2 rounded-full border border-indigo-500/20 bg-indigo-500/10 px-3 py-2 text-indigo-300">
                  <Activity size={13} />
                  {activeJobs.length > 0 ? `${activeJobs.length} running` : `${queuedJobs.length} queued`}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-col gap-3 sm:flex-row lg:flex-col">
            <button
              onClick={scrapeJobs}
              disabled={scrapeDisabled}
              className="inline-flex min-w-52 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/30 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {scraping || hasPendingJobs ? <Loader2 size={17} className="animate-spin" /> : <Play size={17} />}
              {scraping ? "Starting scraper..." : hasPendingJobs ? "Scraping in progress" : "Run job scraping"}
            </button>

            <button
              onClick={() => fetchJobsProgress()}
              disabled={loadingProgress}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-5 py-3 text-sm text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 disabled:opacity-50"
            >
              <RefreshCw size={15} className={loadingProgress ? "animate-spin" : ""} />
              Refresh activity
            </button>
          </div>
        </header>

        {/* Queue overview */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Queue overview</h2>
              <p className="mt-1 text-sm text-zinc-500">Track your scraping jobs and execution status.</p>
            </div>

            <span className={`rounded-full border px-3 py-1.5 text-xs ${hasPendingJobs ? "border-indigo-500/20 bg-indigo-500/10 text-indigo-300" : "border-zinc-700 bg-zinc-900 text-zinc-400"}`}>
              {hasPendingJobs ? "Automation running" : "Queue idle"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <SummaryCard label="Total jobs" value={queueJobs.length} icon={BriefcaseBusiness} color="text-zinc-200" />
            <SummaryCard label="Queued" value={queuedJobs.length} icon={Clock3} color="text-amber-400" />
            <SummaryCard label="Completed" value={completedJobs.length} icon={CheckCircle2} color="text-emerald-400" />
            <SummaryCard label="Failed" value={failedJobs.length} icon={XCircle} color="text-red-400" />
          </div>

          {activeJobs.length > 0 && (
            <div className="flex items-center gap-3 rounded-xl border border-indigo-500/20 bg-indigo-500/5 p-4">
              <Loader2 size={18} className="shrink-0 animate-spin text-indigo-400" />
              <div>
                <p className="text-sm font-medium text-indigo-300">
                  {activeJobs.length} job{activeJobs.length === 1 ? "" : "s"} currently running
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  The queue is being processed. This page refreshes progress automatically.
                </p>
              </div>
            </div>
          )}
        </section>

        {/* LinkedIn connection */}
        <section className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/60">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-5 sm:px-7">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10">
                <LinkIcon size={20} className="text-blue-400" />
              </div>
              <div>
                <h2 className="font-semibold">LinkedIn account</h2>
                <p className="mt-1 text-xs text-zinc-500">Manage your browser session and account connection.</p>
              </div>
            </div>

            <span className={`rounded-full border px-3 py-1.5 text-xs capitalize ${connected ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-400" : "border-amber-500/20 bg-amber-500/10 text-amber-300"}`}>
              {status.replaceAll("_", " ")}
            </span>
          </div>

          <div className="p-5 sm:p-7">
            {loading ? (
              <div className="flex items-center gap-2 py-4 text-sm text-zinc-400">
                <Loader2 size={16} className="animate-spin" />
                Loading account...
              </div>
            ) : connected ? (
              <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
                {linkedin?.pictureUrl ? (
                  <img src={linkedin.pictureUrl} alt="LinkedIn profile" className="h-16 w-16 rounded-full border border-zinc-700 object-cover" />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-800">
                    <UserRound size={27} className="text-zinc-400" />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-zinc-100">{linkedin?.name || "LinkedIn account connected"}</p>
                  {linkedin?.headline && <p className="mt-1 text-sm text-zinc-400">{linkedin.headline}</p>}
                  {linkedin?.location && <p className="mt-1 text-xs text-zinc-500">{linkedin.location}</p>}
                  {linkedin?.profileUrl && (
                    <a href={linkedin.profileUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-xs text-indigo-400 hover:text-indigo-300">
                      View LinkedIn profile <ExternalLink size={12} />
                    </a>
                  )}
                </div>

                <button onClick={closeBrowser} className="rounded-lg border border-zinc-700 px-4 py-2.5 text-sm text-zinc-300 transition hover:border-red-500/30 hover:bg-red-500/5 hover:text-red-300">
                  Disconnect
                </button>
              </div>
            ) : browserOpen ? (
              <div className="space-y-5">
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-5">
                  <h3 className="font-medium text-amber-300">
                    {status === "verification_required" ? "LinkedIn verification required" : "Complete LinkedIn login"}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                    {status === "verification_required"
                      ? "Complete the security check in the browser window before continuing."
                      : "Log in to LinkedIn in the browser window. Once logged in, confirm your session here."}
                  </p>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button onClick={confirmLinkedInLogin} disabled={connecting} className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium transition hover:bg-indigo-500 disabled:opacity-50">
                    {connecting ? "Checking LinkedIn..." : "I've logged in, check now"}
                  </button>
                  <button onClick={closeBrowser} className="rounded-lg border border-zinc-700 px-5 py-2.5 text-sm text-zinc-300 transition hover:bg-zinc-800">
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-medium text-zinc-200">LinkedIn isn't connected</p>
                  <p className="mt-2 max-w-xl text-sm leading-relaxed text-zinc-500">
                    Connect your account using the browser session before running job automation.
                  </p>
                </div>

                <button onClick={connectLinkedIn} disabled={connecting} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-3 text-sm font-medium transition hover:bg-indigo-500 disabled:opacity-50">
                  {connecting && <Loader2 size={16} className="animate-spin" />}
                  {connecting ? "Opening browser..." : "Connect LinkedIn"}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Job activity */}
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Job activity</h2>
              <p className="mt-1 text-sm text-zinc-500">Recent automation runs and their execution details.</p>
            </div>
            <span className="text-xs text-zinc-500">{queueJobs.length} records</span>
          </div>

          <div className="space-y-4">
            {loadingProgress && queueJobs.length === 0 ? (
              <div className="flex items-center justify-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 py-14 text-sm text-zinc-500">
                <Loader2 size={18} className="animate-spin" />
                Loading job activity...
              </div>
            ) : queueJobs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-5 py-14 text-center">
                <BriefcaseBusiness size={30} className="mx-auto text-zinc-600" />
                <p className="mt-4 font-medium text-zinc-300">No job activity yet</p>
                <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-zinc-500">
                  Your scraping runs will appear here with their status, progress and execution details.
                </p>
                <button onClick={scrapeJobs} disabled={scrapeDisabled} className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium transition hover:bg-indigo-500 disabled:opacity-40">
                  <Play size={15} />
                  Run your first scrape
                </button>
              </div>
            ) : (
              [...queueJobs]
                .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
                .map(job => <QueueJobCard key={job.id} job={job} />)
            )}
          </div>
        </section>

        {/* Navigation */}
        <section className="space-y-5">
          <div>
            <h2 className="text-lg font-semibold">Manage automation</h2>
            <p className="mt-1 text-sm text-zinc-500">Configure your profile, search preferences and collected jobs.</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {[
              {
                href: "browser-automation/qualification",
                icon: UserRound,
                title: "Qualification profile",
                description: "Manage your skills, experience, education and professional links.",
                action: "Manage profile"
              },
              {
                href: "browser-automation/preferences",
                icon: Search,
                title: "Job preferences",
                description: "Configure roles, keywords, locations and job filters.",
                action: "Edit preferences"
              },
              {
                href: "browser-automation/jobs",
                icon: BriefcaseBusiness,
                title: "Scraped jobs",
                description: "View collected jobs and explore available opportunities.",
                action: "View jobs"
              },
              {
                href: "browser-automation/profile",
                icon: FileText,
                title: "Automation profile",
                description: "View your automation account details and connection information.",
                action: "View details"
              }
            ].map(item => {
              const Icon = item.icon;

              return (
                <Link key={item.href} href={item.href} className="group rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 transition hover:border-indigo-500/40 hover:bg-zinc-900 sm:p-6">
                  <div className="flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-500/10">
                      <Icon size={19} className="text-indigo-400" />
                    </div>
                    <ChevronRight size={17} className="text-zinc-600 transition group-hover:translate-x-1 group-hover:text-indigo-400" />
                  </div>

                  <h3 className="mt-5 font-semibold text-zinc-100">{item.title}</h3>
                  <p className="mt-2 min-h-10 text-sm leading-relaxed text-zinc-500">{item.description}</p>
                  <p className="mt-5 text-sm font-medium text-indigo-400">{item.action}</p>
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
