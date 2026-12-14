import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CandidateProfile, JobFilters } from '../config/schema.js';
import { LLMRouter } from '../llm/router.js';

export interface ScrapedJob {
  id: string;
  source?: string;
  url: string;
  title: string;
  company: string;
  location: string;
  description: string;
  applyType: 'easy_apply' | 'external' | 'unknown';
}

const MatchSchema = z.object({
  score: z.number().min(0).max(100),
  shouldApply: z.boolean(),
  reason: z.string(),
  highlightedKeywords: z.array(z.string()).default([]),
});

const TailoredSectionsSchema = z.object({
  summary: z.string().min(20),
  skillLines: z
    .array(
      z.object({
        category: z.string().min(1),
        items: z.string().min(1),
      })
    )
    .min(1),
  experienceBlocks: z.record(z.array(z.string().min(10))).default({}),
});

function stripAccidentalLatex(text: string): string {
  return text
    .replace(/\\resumeItem\{([\s\S]*)\}/g, '$1')
    .replace(/\\textbf\{([^}]*)\}/g, '$1')
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/\\\\/g, ' ')
    .trim();
}

export function escapeLatex(text: string): string {
  return stripAccidentalLatex(text)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function extractTaggedBlock(tex: string, key: string): string | null {
  const re = new RegExp(`%\\s*TAILOR_${key}_START\\s*([\\s\\S]*?)%\\s*TAILOR_${key}_END`);
  const match = tex.match(re);
  return match ? match[1].trim() : null;
}

function replaceTaggedBlock(tex: string, key: string, replacement: string): string {
  const re = new RegExp(`(%\\s*TAILOR_${key}_START)[\\s\\S]*?(%\\s*TAILOR_${key}_END)`);
  if (!re.test(tex)) return tex;
  return tex.replace(re, `$1\n${replacement}\n$2`);
}

function findExperienceKeys(tex: string): string[] {
  const keys: string[] = [];
  const re = /%\s*TAILOR_(EXP_\d+)_START/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tex)) !== null) {
    keys.push(m[1]);
  }
  return keys;
}

export async function scoreJobMatch(
  llm: LLMRouter,
  job: ScrapedJob,
  candidate: CandidateProfile,
  filters: JobFilters
): Promise<z.infer<typeof MatchSchema>> {
  const prompt = `Evaluate whether this candidate should apply to the job below.
Return JSON matching: {"score": 0-100, "shouldApply": boolean, "reason": string, "highlightedKeywords": string[]}

CANDIDATE PROFILE:
- Total Years Experience: ${candidate.experience.totalYears}
- Skills (years): ${JSON.stringify(candidate.experience.skillYears)}
- Education: ${candidate.experience.highestDegree} in ${candidate.experience.fieldOfStudy}
- Summary: ${candidate.resumeSummary}
- Target Skills: ${filters.skills.join(', ')}
- Target Country: ${filters.country}
- Accepted Locations: ${filters.locations.join(', ')} (country-wide "${filters.country}", "${filters.country} Remote", and "Remote" within ${filters.country} are all accepted)
- Requires Sponsorship: ${candidate.workAuthorization.requiresSponsorship}

JOB POSTING:
- Title: ${job.title}
- Company: ${job.company}
- Location: ${job.location}
- Description:
${job.description.slice(0, 4500)}`;

  const { data } = await llm.completeJson(
    [
      {
        role: 'system',
        content:
          'You are a strict technical recruiter assistant. Score job fit accurately from 0 to 100 based only on candidate facts. Return valid JSON only.',
      },
      { role: 'user', content: prompt },
    ],
    MatchSchema,
    { temperature: 0.1, maxTokens: 500 }
  );

  return data;
}

export async function tailorLatexResume(params: {
  llm: LLMRouter;
  masterResumePath: string;
  candidate: CandidateProfile;
  job: ScrapedJob;
  outputDir: string;
}): Promise<{ texPath: string; provider: string; model: string }> {
  const { llm, masterResumePath, candidate, job, outputDir } = params;
  const masterTex = fs.readFileSync(masterResumePath, 'utf8');

  const summaryOrig = extractTaggedBlock(masterTex, 'SUMMARY') ?? candidate.resumeSummary;
  const skillsOrig = extractTaggedBlock(masterTex, 'SKILLS') ?? '';
  const expKeys = findExperienceKeys(masterTex);
  const expOrig: Record<string, string> = {};
  for (const k of expKeys) {
    expOrig[k] = extractTaggedBlock(masterTex, k) ?? '';
  }

  const prompt = `Tailor the resume sections below to the target job posting.

STRICT RULES:
1. NEVER invent employers, job titles, dates, degrees, metrics, or technologies not present in the original master resume or candidate profile.
2. NEVER copy technologies from the target job into the summary or skills unless the candidate actually has them in the original resume.
3. Keep all real skills from the original Skills section—simply reorder them so job-relevant skills appear first.
4. Keep bullets concise so the resume stays readable.
5. Return plain text ONLY (no LaTeX commands like \\textbf, \\resumeItem, or \\% in your JSON strings).
6. Return JSON with schema:
{
  "summary": "2-3 sentence tailored summary based strictly on candidate facts",
  "skillLines": [{"category": "Category Name", "items": "Skill 1, Skill 2, ..."}],
  "experienceBlocks": {
    ${expKeys.map((k) => `"${k}": ["bullet 1", "bullet 2"]`).join(',\n    ')}
  }
}

CANDIDATE SKILLS & FACTS:
${JSON.stringify(candidate.experience)}

ORIGINAL MASTER RESUME SECTIONS:
- Summary: ${summaryOrig}
- Skills: ${skillsOrig}
- Experience Blocks: ${JSON.stringify(expOrig)}

TARGET JOB:
- Title: ${job.title}
- Company: ${job.company}
- Description:
${job.description.slice(0, 4500)}`;

  const { data, provider, model } = await llm.completeJson(
    [
      {
        role: 'system',
        content:
          'You are an ATS resume tailoring expert. Reorder skills and sharpen bullet phrasing to align with the target job while staying 100% truthful to the original resume. Output valid JSON only.',
      },
      { role: 'user', content: prompt },
    ],
    TailoredSectionsSchema,
    { temperature: 0.25, maxTokens: 1600 }
  );

  let tailoredTex = masterTex;
  tailoredTex = replaceTaggedBlock(tailoredTex, 'SUMMARY', escapeLatex(data.summary));

  const skillLatex = data.skillLines
    .map(
      (line, idx) =>
        `    \\textbf{${escapeLatex(line.category)}:} ${escapeLatex(line.items)}${
          idx < data.skillLines.length - 1 ? ' \\\\' : ''
        }`
    )
    .join('\n');
  tailoredTex = replaceTaggedBlock(tailoredTex, 'SKILLS', skillLatex);

  for (const key of expKeys) {
    const bullets = data.experienceBlocks[key];
    if (bullets && bullets.length > 0) {
      const bulletsLatex = bullets
        .map((b) => `      \\resumeItem{${escapeLatex(b)}}`)
        .join('\n');
      tailoredTex = replaceTaggedBlock(tailoredTex, key, bulletsLatex);
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const texPath = path.join(outputDir, 'resume.tex');
  fs.writeFileSync(texPath, tailoredTex, 'utf8');

  return { texPath, provider, model };
}
