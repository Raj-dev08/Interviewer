
import { create } from "zustand";
import { axiosInstance } from "@/lib/api";
import toast from "react-hot-toast";

// Browser
export type BrowserStatus =
  | "idle"
  | "opening"
  | "waiting_for_login"
  | "verification_required"
  | "connected"
  | "closed"
  | "error";

// Job search preferences
export type SearchPreference = {
  role: string[];
  keywords: string[];
  locations: string[];
  remote: boolean;
  experience: string;
  employmentType: string[];
  excludedCompanies: string[];
};

type LinkedInProfile = {
  name?: string;
  headline?: string;
  profileUrl?: string;
  email?: string;
  location?: string;
  pictureUrl?: string;
};


export type QueueJob = {
  id: string;
  name: string;
  state: string;
  progress: number | Record<string, any>;
  result: any;
  error: string | null;
  createdAt: number;
  processedAt: number | null;
  finishedAt: number | null;
};


export type AutomationProfile = {
  userId?: string;
  email?: string;
  emailConnected?: boolean;
  searchPreference?: SearchPreference[];
  linkdinProfile?: string | null;
  linkedinProfile?: LinkedInProfile | null;
  automationEnabled?: boolean;
  timezone?: string;
  browserSession?: {
    status?: BrowserStatus;
    userConfirmedLogin?: boolean;
    lastConnectedAt?: string | null;
    lastDisconnectedAt?: string | null;
    lastError?: string | null;
  };
};

// Qualification
export type QualificationLink = {
  linkName: string;
  link: string;
};

export type QualificationExperience = {
  company: string;
  role: string;
  description: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
};

export type QualificationEducation = {
  institution: string;
  degree: string;
  field: string;
  startDate: string;
  endDate: string;
};

export type QualificationProfile = {
  userId?: string;
  skills: string[];
  summary: string;
  links: QualificationLink[];
  experience: QualificationExperience[];
  education: QualificationEducation[];
  preferences: {
    jobTypes: string[];
    locations: string[];
    remoteOnly: boolean;
    expectedSalary: {
      min?: number;
      max?: number;
      currency: string;
    };
  };
};

// Jobs
export type UserJob = {
  _id: string;
  title?: string;
  company?: string;
  location?: string;
  description?: string;
  url?: string;
  status?: string;
  [key: string]: any;
};

const emptyQualification: QualificationProfile = {
  skills: [],
  summary: "",
  links: [],
  experience: [],
  education: [],
  preferences: {
    jobTypes: ["Full-time", "Internship"],
    locations: [],
    remoteOnly: false,
    expectedSalary: {
      currency: "INR",
    },
  },
};

type AutomationState = {
  // Data
  profile: AutomationProfile | null;
  qualification: QualificationProfile | null;
  userJobs: UserJob[];

  // Status
  browserStatus: BrowserStatus;
  loading: boolean;
  connecting: boolean;
  scraping: boolean;
  savingPreferences: boolean;
  loadingQualification: boolean;
  savingQualification: boolean;
  loadingJobs: boolean;
  queueJobs: QueueJob[];
  loadingProgress: boolean;
  fetchJobsProgress: (silent?: boolean) => Promise<void>;

  // Automation
  scrapeJobs: () => Promise<boolean>;
  fetchAutomationData: (silent?: boolean) => Promise<void>;
  connectLinkedIn: () => Promise<boolean>;
  refreshBrowserStatus: () => Promise<void>;
  confirmLinkedInLogin: () => Promise<boolean>;
  closeBrowser: () => Promise<boolean>;
  updatePreferences: (preferences: Partial<AutomationProfile>) => Promise<boolean>;

  // Qualification
  fetchQualification: () => Promise<void>;
  updateQualification: (data: Partial<QualificationProfile>) => Promise<boolean>;

  // Jobs
  fetchUserJobs: () => Promise<void>;
};

export const useAutomationStore = create<AutomationState>((set, get) => ({
  profile: null,
  qualification: null,
  userJobs: [],
  queueJobs: [],
  loadingProgress: false,

  browserStatus: "idle",
  loading: false,
  connecting: false,
  scraping: false,
  savingPreferences: false,
  loadingQualification: false,
  savingQualification: false,
  loadingJobs: false,

  // Fetch automation profile and browser status
  fetchAutomationData: async (silent = false) => {
    if (!silent) set({ loading: true });

    try {
      const [profileRes, statusRes] = await Promise.all([
        axiosInstance.get("/automation/profile"),
        axiosInstance.get("/automation/browser/status"),
      ]);

      set({
        profile: profileRes.data.data,
        browserStatus: statusRes.data.data.status || "idle",
      });
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to load automation data");
    } finally {
      if (!silent) set({ loading: false });
    }
  },


  fetchJobsProgress: async (silent = false) => {
    if (!silent) set({ loadingProgress: true });

    try {
      const res = await axiosInstance.get("/automation/queue/progress");

      // The worker returns { total, jobs } directly.
      const jobs = Array.isArray(res.data.jobs) ? res.data.jobs : [];

      set({ queueJobs: jobs });
    } catch (error: any) {
      // Polling should not spam the user with error toasts.
      if (!silent) {
        toast.error(
          error.response?.data?.message || "Failed to load job progress"
        );
      }
    } finally {
      if (!silent) set({ loadingProgress: false });
    }
  },


  // Open LinkedIn browser
  connectLinkedIn: async () => {
    set({ connecting: true, browserStatus: "opening" });

    try {
      const res = await axiosInstance.post("/automation/browser/open");
      const status = res.data.data.status || "waiting_for_login";

      set({ browserStatus: status });

      toast.success(
        status === "connected"
          ? "LinkedIn already logged in. Browser closed."
          : "Browser opened. Log in to LinkedIn."
      );

      return true;
    } catch (error: any) {
      set({ browserStatus: "error" });
      toast.error(error.response?.data?.message || "Failed to open browser");
      return false;
    } finally {
      set({ connecting: false });
    }
  },

  // Check browser status
  refreshBrowserStatus: async () => {
    try {
      const res = await axiosInstance.get("/automation/browser/status");
      const next: BrowserStatus = res.data.data.status || "idle";
      const prev = get().browserStatus;

      set({ browserStatus: next });

      if (next === "connected" && prev !== "connected" && prev !== "idle") {
        toast.success("LinkedIn connected. Browser closed.");
      }
    } catch {
      // Silent polling failure
    }
  },

  // Confirm LinkedIn login
  confirmLinkedInLogin: async () => {
    set({ connecting: true });

    try {
      const res = await axiosInstance.post("/automation/browser/confirm");

      set({ browserStatus: res.data.data.status || "connected" });
      toast.success("LinkedIn account connected successfully");

      return true;
    } catch (error: any) {
      set({
        browserStatus: error.response?.data?.data?.status || "waiting_for_login",
      });

      toast.error(error.response?.data?.message || "LinkedIn login not detected");
      return false;
    } finally {
      set({ connecting: false });
    }
  },

  // Close LinkedIn browser
  closeBrowser: async () => {
    try {
      await axiosInstance.post("/automation/browser/close");
      set({ browserStatus: "closed" });
      toast.success("Browser disconnected");
      return true;
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to close browser");
      return false;
    }
  },

  // Update automation preferences
  updatePreferences: async (preferences) => {
    set({ savingPreferences: true });

    try {
      const res = await axiosInstance.patch("/automation/preferences", preferences);

      set({ profile: res.data.data ?? res.data });
      toast.success("Preferences saved");

      return true;
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to save preferences");
      return false;
    } finally {
      set({ savingPreferences: false });
    }
  },

  // Start job scraping
  scrapeJobs: async () => {
    if (get().scraping) return false;

    set({ scraping: true });

    try {
      const res = await axiosInstance.post("/automation/jobs/scrape");

      toast.success(res.data.message || "Job scraping started");

      await get().fetchJobsProgress(true);

      return true;
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to start job scraping");
      return false;
    } finally {
      set({ scraping: false });
    }
  },
  // Fetch qualification profile
  fetchQualification: async () => {
    set({ loadingQualification: true });

    try {
      const res = await axiosInstance.get("/automation/qualification");

      set({
        qualification: {
          ...emptyQualification,
          ...res.data.data,
          preferences: {
            ...emptyQualification.preferences,
            ...res.data.data?.preferences,
            expectedSalary: {
              ...emptyQualification.preferences.expectedSalary,
              ...res.data.data?.preferences?.expectedSalary,
            },
          },
        },
      });
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to load qualification profile");
    } finally {
      set({ loadingQualification: false });
    }
  },

  // Update qualification profile
  updateQualification: async (data) => {
    set({ savingQualification: true });

    try {
      const res = await axiosInstance.patch("/automation/qualification", data);
      const saved = res.data.data;

      set({
        qualification: {
          ...emptyQualification,
          ...saved,
          preferences: {
            ...emptyQualification.preferences,
            ...saved?.preferences,
            expectedSalary: {
              ...emptyQualification.preferences.expectedSalary,
              ...saved?.preferences?.expectedSalary,
            },
          },
        },
      });

      toast.success("Qualification profile saved");
      return true;
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to save qualification profile");
      return false;
    } finally {
      set({ savingQualification: false });
    }
  },

  // Fetch scraped jobs
  fetchUserJobs: async () => {
    set({ loadingJobs: true });

    try {
      const res = await axiosInstance.get("/automation/jobs");

      const data = res.data.data;
      const jobs = Array.isArray(data)
        ? data
        : data?.jobs || [];

      set({ userJobs: jobs });
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Failed to load jobs");
    } finally {
      set({ loadingJobs: false });
    }
  },
}));
