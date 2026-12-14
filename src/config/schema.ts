import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

export const JobSourceEnum = z.enum([
  'linkedin',
  'naukri',
  'indeed',
  'wellfound',
  'foundit',
  'instahyre',
]);
export type JobSource = z.infer<typeof JobSourceEnum>;

const FiltersSchema = z.object({
  country: z.string().min(1),
  locations: z.array(z.string()).default([]),
  keywords: z.array(z.string().min(1)).min(1),
  skills: z.array(z.string()).default([]),
  experienceLevels: z
    .array(z.enum(['internship', 'entry', 'associate', 'mid_senior', 'director', 'executive']))
    .default([]),
  workplaceTypes: z.array(z.enum(['onsite', 'remote', 'hybrid'])).default([]),
  datePosted: z.enum(['any', 'past_24h', 'past_week', 'past_month']).default('past_week'),
  easyApplyOnly: z.boolean().default(false),
  includeExternalSites: z.boolean().default(true),
  jobSources: z.array(JobSourceEnum).default(['linkedin', 'naukri', 'indeed', 'wellfound', 'foundit', 'instahyre']),
  customCareerUrls: z.array(z.string().url()).default([]),
  minMatchScore: z.number().min(0).max(100).default(60),
  maxApplicationsPerRun: z.number().int().min(1).max(100).default(10),
  excludeCompanies: z.array(z.string()).default([]),
  excludeTitleKeywords: z.array(z.string()).default([]),
  alwaysApplyTitleKeywords: z.array(z.string()).default([]),
});

const CandidateSchema = z.object({
  personal: z.object({
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    fullName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().min(1),
    phoneCountryCode: z.string().default('+1'),
    city: z.string().default(''),
    state: z.string().default(''),
    country: z.string().default(''),
    postalCode: z.string().default(''),
    linkedinUrl: z.string().default(''),
    githubUrl: z.string().default(''),
    portfolioUrl: z.string().default(''),
  }),
  workAuthorization: z.object({
    authorizedInTargetCountry: z.boolean().default(true),
    requiresSponsorship: z.boolean().default(false),
    visaStatus: z.string().default(''),
    noticePeriodDays: z.number().default(14),
    willingToRelocate: z.boolean().default(true),
  }),
  compensation: z.object({
    expectedSalary: z.string().default(''),
    currency: z.string().default('USD'),
  }),
  experience: z.object({
    totalYears: z.number().default(0),
    skillYears: z.record(z.number()).default({}),
    highestDegree: z.string().default("Bachelor's Degree"),
    fieldOfStudy: z.string().default(''),
    university: z.string().default(''),
    graduationYear: z.string().default(''),
  }),
  resumeSummary: z.string().default(''),
  fallbackResumePdfPath: z.string().default(''),
  commonAnswers: z.record(z.string()).default({}),
});

export type JobFilters = z.infer<typeof FiltersSchema>;
export type CandidateProfile = z.infer<typeof CandidateSchema>;
export type SubmitMode = 'review' | 'auto_easy_apply';
export type TailorResumeMode = 'always' | 'smart' | 'off';

export interface AppConfig {
  linkedinEmail: string;
  linkedinPassword: string;
  submitMode: SubmitMode;
  tailorResumeMode: TailorResumeMode;
  baseResumeScoreThreshold: number;
  headless: boolean;
  browserProfileDir: string;
  llmProviders: string[];
  ollamaBaseUrl: string;
  ollamaModel: string;
  groqApiKey: string;
  groqModel: string;
  geminiApiKey: string;
  geminiModel: string;
  openrouterApiKey: string;
  openrouterModel: string;
  githubModelsToken: string;
  githubModelsModel: string;
  latexCompiler: string;
  filtersPath: string;
  candidatePath: string;
  masterResumePath: string;
}

function resolveWithExample(primaryRel: string, fallbackRel: string): string {
  const primary = path.resolve(primaryRel);
  if (fs.existsSync(primary)) return primary;
  const fallback = path.resolve(fallbackRel);
  if (fs.existsSync(fallback)) return fallback;
  throw new Error(`Missing required file: ${primaryRel} (and fallback ${fallbackRel})`);
}

export function loadAppConfig(): AppConfig {
  const submitModeRaw = (process.env.SUBMIT_MODE || 'review').trim();
  const submitMode: SubmitMode = submitModeRaw === 'auto_easy_apply' ? 'auto_easy_apply' : 'review';
  const tailorModeRaw = (process.env.TAILOR_RESUME_MODE || 'smart').trim().toLowerCase();
  const tailorResumeMode: TailorResumeMode =
    tailorModeRaw === 'always' || tailorModeRaw === 'off' ? tailorModeRaw : 'smart';
  const thresholdRaw = Number(process.env.BASE_RESUME_SCORE_THRESHOLD || '85');
  const baseResumeScoreThreshold = Number.isFinite(thresholdRaw) ? thresholdRaw : 85;

  return {
    linkedinEmail: process.env.LINKEDIN_EMAIL || '',
    linkedinPassword: process.env.LINKEDIN_PASSWORD || '',
    submitMode,
    tailorResumeMode,
    baseResumeScoreThreshold,
    headless: process.env.HEADLESS === 'true',
    browserProfileDir: path.resolve(process.env.BROWSER_PROFILE_DIR || '.browser-profile'),
    llmProviders: (process.env.LLM_PROVIDERS || 'ollama,groq,gemini,openrouter,github')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    ollamaBaseUrl: (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, ''),
    ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5:7b',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.3-70b-instruct:free',
    githubModelsToken: process.env.GITHUB_MODELS_TOKEN || '',
    githubModelsModel: process.env.GITHUB_MODELS_MODEL || 'gpt-4o-mini',
    latexCompiler: process.env.LATEX_COMPILER || 'auto',
    filtersPath: resolveWithExample('config/filters.json', 'config/filters.example.json'),
    candidatePath: resolveWithExample('config/candidate.json', 'config/candidate.example.json'),
    masterResumePath: resolveWithExample('resume/master_resume.tex', 'resume/master_resume.example.tex'),
  };
}

export function loadFilters(filePath: string): JobFilters {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return FiltersSchema.parse(raw);
}

export function loadCandidate(filePath: string): CandidateProfile {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return CandidateSchema.parse(raw);
}
