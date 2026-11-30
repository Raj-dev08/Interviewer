
"use client";

import { useEffect } from "react";
import Link from "next/link";
import {
  ArrowLeft, BriefcaseBusiness, Building2, MapPin,
  ExternalLink, Loader2, RefreshCw, Search,
  CalendarDays
} from "lucide-react";

import { useAutomationStore } from "@/store/useAutomation";

export default function UserJobsPage() {
  const {
    userJobs,
    loadingJobs,
    scraping,
    fetchUserJobs,
    scrapeJobs,
  } = useAutomationStore();

  useEffect(() => {
    fetchUserJobs();
  }, [fetchUserJobs]);

  const handleScrape = async () => {
    const started = await scrapeJobs();
    if (started) fetchUserJobs();
  };

  const getDate = (date?: string) => {
    if (!date) return null;

    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime())
      ? null
      : parsed.toLocaleDateString();
  };

  return (
    <main className="min-h-screen bg-[#09090b] p-5 text-zinc-100 sm:p-8">
      <div className="mx-auto max-w-5xl space-y-7">
        <header>
          <Link
            href="/client/browser-automation"
            className="mb-5 inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
          >
            <ArrowLeft size={16} /> Back
          </Link>

          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-sm text-indigo-400">Automation / Jobs</p>
              <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                Scraped jobs
              </h1>
              <p className="mt-2 text-sm text-zinc-500">
                Review the opportunities collected from your job searches.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={fetchUserJobs}
                disabled={loadingJobs}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-4 text-sm text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:opacity-50"
              >
                <RefreshCw size={15} className={loadingJobs ? "animate-spin" : ""} />
                Refresh
              </button>

              <button
                onClick={handleScrape}
                disabled={scraping}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                {scraping ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                {scraping ? "Starting..." : "Scrape jobs"}
              </button>
            </div>
          </div>
        </header>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
            <p className="text-sm text-zinc-500">Total jobs</p>
            <p className="mt-2 text-3xl font-semibold tabular-nums">
              {userJobs.length}
            </p>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
            <p className="text-sm text-zinc-500">Job collection</p>
            <p className="mt-2 text-sm font-medium text-emerald-400">
              {loadingJobs ? "Updating..." : "Ready"}
            </p>
          </div>
        </div>

        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Your opportunities</h2>
            <span className="text-xs text-zinc-500">
              {userJobs.length} jobs found
            </span>
          </div>

          {loadingJobs && userJobs.length === 0 ? (
            <div className="flex min-h-52 items-center justify-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 text-sm text-zinc-400">
              <Loader2 size={18} className="animate-spin text-indigo-400" />
              Loading jobs...
            </div>
          ) : userJobs.length === 0 ? (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-5 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-zinc-500">
                <BriefcaseBusiness size={22} />
              </div>

              <h3 className="mt-4 font-medium">No jobs found yet</h3>
              <p className="mt-2 max-w-sm text-sm text-zinc-500">
                Start a job scrape to collect opportunities matching your search preferences.
              </p>

              <button
                onClick={handleScrape}
                disabled={scraping}
                className="mt-5 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                {scraping ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                Start scraping
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {userJobs.map((job, index) => {
                const title = job.title || job.jobTitle || "Untitled position";
                const company = job.company || job.companyName || "Unknown company";
                const location = job.location || job.jobLocation;
                const url = job.url || job.jobUrl || job.applyUrl;
                const date = getDate(job.createdAt || job.postedAt);
                const description = job.description || job.jobDescription;
                const status = job.status || "scraped";

                return (
                  <article
                    key={job._id || index}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 transition hover:border-zinc-700"
                  >
                    <div className="flex flex-col justify-between gap-4 sm:flex-row">
                      <div className="min-w-0">
                        <h3 className="break-words font-semibold text-zinc-100">
                          {title}
                        </h3>

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-zinc-400">
                          <span className="inline-flex items-center gap-1.5">
                            <Building2 size={14} />
                            {company}
                          </span>

                          {location && (
                            <span className="inline-flex items-center gap-1.5">
                              <MapPin size={14} />
                              {location}
                            </span>
                          )}

                          {date && (
                            <span className="inline-flex items-center gap-1.5">
                              <CalendarDays size={14} />
                              {date}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-400">
                          {String(status).replaceAll("_", " ")}
                        </span>

                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-800 px-3 text-xs text-indigo-400 transition hover:border-indigo-500/40 hover:bg-indigo-500/5"
                          >
                            View job <ExternalLink size={13} />
                          </a>
                        )}
                      </div>
                    </div>

                    {description && (
                      <p className="mt-4 line-clamp-3 whitespace-pre-line text-sm leading-6 text-zinc-500">
                        {description}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
