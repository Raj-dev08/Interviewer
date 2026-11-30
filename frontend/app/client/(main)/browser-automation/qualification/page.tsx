
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft, Loader2, Save, Plus, X, UserRound,
  Code2, Link2, BriefcaseBusiness, GraduationCap,
  SlidersHorizontal, Globe2
} from "lucide-react";

import {
  useAutomationStore,
  type QualificationProfile,
  type QualificationExperience,
  type QualificationEducation,
  type QualificationLink,
} from "@/store/useAutomation";

const emptyForm: QualificationProfile = {
  skills: [],
  summary: "",
  links: [],
  experience: [],
  education: [],
  preferences: {
    jobTypes: ["Full-time", "Internship"],
    locations: [],
    remoteOnly: false,
    expectedSalary: { currency: "INR" },
  },
};

const inputClass = "h-11 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-indigo-500";
const textareaClass = "w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-600 focus:border-indigo-500";
const buttonClass = "inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-300 transition hover:border-indigo-500/50 hover:text-white";

function Section({ icon: Icon, title, description, children }: any) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-indigo-400">
          <Icon size={17} />
        </div>
        <div>
          <h2 className="font-semibold text-zinc-100">{title}</h2>
          <p className="mt-1 text-sm text-zinc-500">{description}</p>
        </div>
      </div>
      <div className="mt-6 space-y-4">{children}</div>
    </section>
  );
}

function Field({ label, children }: any) {
  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium text-zinc-300">{label}</label>
      {children}
    </div>
  );
}

function TagInput({ label, items, onChange, placeholder }: {
  label: string;
  items: string[];
  onChange: (items: string[]) => void;
  placeholder: string;
}) {
  const [value, setValue] = useState("");

  const add = () => {
    const item = value.trim();

    if (!item || items.some(v => v.toLowerCase() === item.toLowerCase())) return;

    onChange([...items, item]);
    setValue("");
  };

  return (
    <Field label={label}>
      <div className="flex gap-2">
        <input
          className={inputClass}
          value={value}
          placeholder={placeholder}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" onClick={add} disabled={!value.trim()} className={`${buttonClass} shrink-0 disabled:opacity-40`}>
          <Plus size={15} /> Add
        </button>
      </div>

      {items.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-2">
          {items.map((item, i) => (
            <span key={`${item}-${i}`} className="inline-flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300">
              {item}
              <button type="button" onClick={() => onChange(items.filter((_, index) => index !== i))} className="text-zinc-500 hover:text-red-400">
                <X size={13} />
              </button>
            </span>
          ))}
        </div>
      )}
    </Field>
  );
}

function createExperience(): QualificationExperience {
  return {
    company: "",
    role: "",
    description: "",
    startDate: "",
    endDate: "",
    isCurrent: false,
  };
}

function createEducation(): QualificationEducation {
  return {
    institution: "",
    degree: "",
    field: "",
    startDate: "",
    endDate: "",
  };
}

function createLink(): QualificationLink {
  return { linkName: "", link: "" };
}

export default function QualificationPage() {
  const router = useRouter();

  const {
    qualification,
    loadingQualification,
    savingQualification,
    fetchQualification,
    updateQualification,
  } = useAutomationStore();

  const [form, setForm] = useState<QualificationProfile>(emptyForm);

  useEffect(() => {
    if (!qualification) fetchQualification();
  }, [qualification, fetchQualification]);

  useEffect(() => {
    if (!qualification) return;

    setForm({
      ...emptyForm,
      ...qualification,
      skills: qualification.skills || [],
      links: qualification.links || [],
      experience: qualification.experience || [],
      education: qualification.education || [],
      preferences: {
        ...emptyForm.preferences,
        ...qualification.preferences,
        expectedSalary: {
          ...emptyForm.preferences.expectedSalary,
          ...qualification.preferences?.expectedSalary,
        },
      },
    });
  }, [qualification]);

  const update = <K extends keyof QualificationProfile>(
    key: K,
    value: QualificationProfile[K]
  ) => setForm(prev => ({ ...prev, [key]: value }));

  const updatePreference = (key: string, value: any) => {
    setForm(prev => ({
      ...prev,
      preferences: { ...prev.preferences, [key]: value },
    }));
  };

  const updateSalary = (key: "min" | "max" | "currency", value: any) => {
    setForm(prev => ({
      ...prev,
      preferences: {
        ...prev.preferences,
        expectedSalary: {
          ...prev.preferences.expectedSalary,
          [key]: value,
        },
      },
    }));
  };

  const updateListItem = <T extends object>(
    key: "links" | "experience" | "education",
    index: number,
    field: keyof T,
    value: any
  ) => {
    setForm(prev => ({
      ...prev,
      [key]: (prev[key] as T[]).map((item, i) =>
        i === index ? { ...item, [field]: value } : item
      ),
    }));
  };

  const removeItem = (key: "links" | "experience" | "education", index: number) => {
    setForm(prev => ({
      ...prev,
      [key]: prev[key].filter((_, i) => i !== index),
    }));
  };

  const toggleJobType = (type: string) => {
    const current = form.preferences.jobTypes || [];

    updatePreference(
      "jobTypes",
      current.includes(type)
        ? current.filter(item => item !== type)
        : [...current, type]
    );
  };

  const save = async () => {
    await updateQualification(form);
  };

  if (loadingQualification && !qualification) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        <div className="flex items-center gap-3 text-sm">
          <Loader2 size={19} className="animate-spin text-indigo-400" />
          Loading qualification profile...
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#09090b] text-zinc-100">
      <div className="mx-auto max-w-4xl px-5 pb-12 pt-10 sm:px-8">
        <header className="mb-7">
          <button onClick={() => router.back()} className="mb-5 inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-zinc-400 transition hover:bg-zinc-900 hover:text-white">
            <ArrowLeft size={16} /> Back
          </button>

          <p className="text-sm text-indigo-400">Automation / Profile</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
            Qualification profile
          </h1>
          <p className="mt-2 text-sm text-zinc-500">
            Add your professional information to improve job matching and application preparation.
          </p>
        </header>

        <div className="space-y-5">
          <Section icon={UserRound} title="Professional summary" description="Introduce yourself and describe your professional background.">
            <Field label="Summary">
              <textarea
                rows={5}
                className={textareaClass}
                placeholder="Write a short professional summary..."
                value={form.summary}
                onChange={e => update("summary", e.target.value)}
              />
            </Field>
          </Section>

          <Section icon={Code2} title="Skills" description="Add technologies, tools and skills you can work with.">
            <TagInput
              label="Technical skills"
              placeholder="e.g. Node.js, TypeScript, MongoDB"
              items={form.skills}
              onChange={value => update("skills", value)}
            />
          </Section>

          <Section icon={Link2} title="Professional links" description="Add your portfolio, GitHub, LinkedIn and other profiles.">
            {form.links.map((link, i) => (
              <div key={i} className="rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
                <div className="mb-4 flex items-center justify-between">
                  <span className="text-sm font-medium text-zinc-300">Link {i + 1}</span>
                  <button onClick={() => removeItem("links", i)} className="text-zinc-500 hover:text-red-400">
                    <X size={16} />
                  </button>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Link name">
                    <input className={inputClass} placeholder="GitHub" value={link.linkName} onChange={e => updateListItem<QualificationLink>("links", i, "linkName", e.target.value)} />
                  </Field>
                  <Field label="URL">
                    <input className={inputClass} placeholder="https://github.com/username" value={link.link} onChange={e => updateListItem<QualificationLink>("links", i, "link", e.target.value)} />
                  </Field>
                </div>
              </div>
            ))}

            <button onClick={() => update("links", [...form.links, createLink()])} className={buttonClass}>
              <Plus size={15} /> Add link
            </button>
          </Section>

          <Section icon={BriefcaseBusiness} title="Experience" description="Add your previous and current professional experience.">
            {form.experience.map((item, i) => (
              <div key={i} className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-zinc-300">Experience {i + 1}</span>
                  <button onClick={() => removeItem("experience", i)} className="text-zinc-500 hover:text-red-400">
                    <X size={16} />
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Company">
                    <input className={inputClass} placeholder="Company name" value={item.company} onChange={e => updateListItem<QualificationExperience>("experience", i, "company", e.target.value)} />
                  </Field>
                  <Field label="Role">
                    <input className={inputClass} placeholder="Backend Developer" value={item.role} onChange={e => updateListItem<QualificationExperience>("experience", i, "role", e.target.value)} />
                  </Field>
                  <Field label="Start date">
                    <input type="date" className={inputClass} value={item.startDate?.slice(0, 10) || ""} onChange={e => updateListItem<QualificationExperience>("experience", i, "startDate", e.target.value)} />
                  </Field>
                  <Field label="End date">
                    <input type="date" disabled={item.isCurrent} className={inputClass} value={item.endDate?.slice(0, 10) || ""} onChange={e => updateListItem<QualificationExperience>("experience", i, "endDate", e.target.value)} />
                  </Field>
                </div>

                <label className="flex items-center gap-2 text-sm text-zinc-400">
                  <input type="checkbox" checked={item.isCurrent} onChange={e => {
                    updateListItem<QualificationExperience>("experience", i, "isCurrent", e.target.checked);
                    if (e.target.checked) updateListItem<QualificationExperience>("experience", i, "endDate", "");
                  }} className="accent-indigo-500" />
                  Currently working here
                </label>

                <Field label="Description">
                  <textarea rows={3} className={textareaClass} placeholder="Describe your responsibilities and achievements..." value={item.description} onChange={e => updateListItem<QualificationExperience>("experience", i, "description", e.target.value)} />
                </Field>
              </div>
            ))}

            <button onClick={() => update("experience", [...form.experience, createExperience()])} className={buttonClass}>
              <Plus size={15} /> Add experience
            </button>
          </Section>

          <Section icon={GraduationCap} title="Education" description="Add your academic qualifications.">
            {form.education.map((item, i) => (
              <div key={i} className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-zinc-300">Education {i + 1}</span>
                  <button onClick={() => removeItem("education", i)} className="text-zinc-500 hover:text-red-400">
                    <X size={16} />
                  </button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Institution">
                    <input className={inputClass} placeholder="College or university" value={item.institution} onChange={e => updateListItem<QualificationEducation>("education", i, "institution", e.target.value)} />
                  </Field>
                  <Field label="Degree">
                    <input className={inputClass} placeholder="BCA" value={item.degree} onChange={e => updateListItem<QualificationEducation>("education", i, "degree", e.target.value)} />
                  </Field>
                  <Field label="Field of study">
                    <input className={inputClass} placeholder="Computer Applications" value={item.field} onChange={e => updateListItem<QualificationEducation>("education", i, "field", e.target.value)} />
                  </Field>
                  <Field label="Start date">
                    <input type="date" className={inputClass} value={item.startDate?.slice(0, 10) || ""} onChange={e => updateListItem<QualificationEducation>("education", i, "startDate", e.target.value)} />
                  </Field>
                  <Field label="End date">
                    <input type="date" className={inputClass} value={item.endDate?.slice(0, 10) || ""} onChange={e => updateListItem<QualificationEducation>("education", i, "endDate", e.target.value)} />
                  </Field>
                </div>
              </div>
            ))}

            <button onClick={() => update("education", [...form.education, createEducation()])} className={buttonClass}>
              <Plus size={15} /> Add education
            </button>
          </Section>

          <Section icon={SlidersHorizontal} title="Job preferences" description="Set additional preferences for job matching.">
            <TagInput
              label="Preferred job locations"
              placeholder="e.g. Kolkata, India"
              items={form.preferences.locations}
              onChange={value => updatePreference("locations", value)}
            />

            <Field label="Employment types">
              <div className="flex flex-wrap gap-2">
                {["Full-time", "Part-time", "Contract", "Internship"].map(type => {
                  const selected = form.preferences.jobTypes.includes(type);

                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => toggleJobType(type)}
                      className={`rounded-lg border px-3 py-2 text-sm transition ${
                        selected
                          ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                          : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-white"
                      }`}
                    >
                      {selected ? "✓ " : ""}{type}
                    </button>
                  );
                })}
              </div>
            </Field>

            <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-zinc-800 bg-zinc-950/50 p-4">
              <div className="flex items-center gap-3">
                <Globe2 size={18} className="text-indigo-400" />
                <div>
                  <p className="text-sm font-medium text-zinc-200">Remote only</p>
                  <p className="mt-1 text-xs text-zinc-500">Prefer fully remote opportunities.</p>
                </div>
              </div>
              <input type="checkbox" checked={form.preferences.remoteOnly} onChange={e => updatePreference("remoteOnly", e.target.checked)} className="h-5 w-5 accent-indigo-500" />
            </label>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Minimum salary">
                <input type="number" min="0" className={inputClass} placeholder="e.g. 300000" value={form.preferences.expectedSalary.min ?? ""} onChange={e => updateSalary("min", e.target.value === "" ? undefined : Number(e.target.value))} />
              </Field>
              <Field label="Maximum salary">
                <input type="number" min="0" className={inputClass} placeholder="e.g. 600000" value={form.preferences.expectedSalary.max ?? ""} onChange={e => updateSalary("max", e.target.value === "" ? undefined : Number(e.target.value))} />
              </Field>
              <Field label="Currency">
                <select className={inputClass} value={form.preferences.expectedSalary.currency} onChange={e => updateSalary("currency", e.target.value)}>
                  <option value="INR">INR</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </Field>
            </div>
          </Section>
        </div>

        <footer className="mt-6 rounded-xl border border-zinc-800 bg-zinc-900/80 p-4 sm:p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-zinc-500">
              Keep your qualifications updated for better job matching.
            </p>

            <button
              onClick={save}
              disabled={savingQualification}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-6 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {savingQualification ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
              {savingQualification ? "Saving..." : "Save profile"}
            </button>
          </div>
        </footer>
      </div>
    </main>
  );
}
