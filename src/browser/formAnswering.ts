import { z } from 'zod';
import { CandidateProfile } from '../config/schema.js';
import { LLMRouter } from '../llm/router.js';
import { ScrapedJob } from '../resume/tailor.js';

export interface FormFieldDescriptor {
  label: string;
  type: 'text' | 'number' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'radio' | 'checkbox';
  required: boolean;
  options?: string[];
  currentValue?: string;
}

const FieldAnswerSchema = z.object({
  answer: z.string(),
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
});

function matchDeterministicAnswer(
  field: FormFieldDescriptor,
  candidate: CandidateProfile
): string | null {
  const q = field.label.toLowerCase();
  const p = candidate.personal;
  const wa = candidate.workAuthorization;

  if (/\bfirst\s*name\b/.test(q)) return p.firstName;
  if (/\blast\s*name\b|\bsurname\b/.test(q)) return p.lastName;
  if (/\bfull\s*name\b|\byour\s*name\b/.test(q)) return p.fullName;
  if (/\be-?mail\b/.test(q)) return p.email;
  if (/\bphone\b|\bmobile\b/.test(q) && !/country\s*code/.test(q)) return p.phone;
  if (/country\s*code/.test(q)) return p.phoneCountryCode;
  if (/\bcity\b/.test(q)) return p.city;
  if (/\bstate\b|\bprovince\b/.test(q)) return p.state;
  if (/\bcountry\b/.test(q)) return p.country;
  if (/\bzip\b|\bpostal\b/.test(q)) return p.postalCode;
  if (/linkedin/.test(q)) return p.linkedinUrl;
  if (/github/.test(q)) return p.githubUrl;
  if (/portfolio|website|personal\s*site/.test(q)) return p.portfolioUrl || p.githubUrl;

  if (/authoriz(ed|ation)|legally\s*(able|permitted)\s*to\s*work/.test(q)) {
    return wa.authorizedInTargetCountry ? 'Yes' : 'No';
  }
  if (/sponsor(ship)?|visa\s*sponsorship/.test(q)) {
    return wa.requiresSponsorship ? 'Yes' : 'No';
  }
  if (/relocat(e|ion)/.test(q)) {
    return wa.willingToRelocate ? 'Yes' : 'No';
  }
  if (/notice\s*period/.test(q)) return String(wa.noticePeriodDays);
  if (/salary|compensation|pay\s*expect/.test(q) && candidate.compensation.expectedSalary) {
    return candidate.compensation.expectedSalary;
  }

  for (const [skill, yrs] of Object.entries(candidate.experience.skillYears)) {
    const escaped = skill.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`how\\s*many\\s*years.*\\b${escaped}\\b|years\\s*of.*\\b${escaped}\\b`).test(q)) {
      return String(yrs);
    }
  }

  if (/how\s*many\s*years.*experience|total\s*years/.test(q)) {
    return String(candidate.experience.totalYears);
  }

  return null;
}

function pickBestOption(rawAnswer: string, options: string[]): string {
  const norm = rawAnswer.trim().toLowerCase();
  const exact = options.find((o) => o.trim().toLowerCase() === norm);
  if (exact) return exact;
  const partial = options.find(
    (o) => o.trim().toLowerCase().includes(norm) || norm.includes(o.trim().toLowerCase())
  );
  return partial ?? options[0] ?? rawAnswer;
}

export async function resolveFieldAnswer(params: {
  llm: LLMRouter;
  field: FormFieldDescriptor;
  candidate: CandidateProfile;
  job: ScrapedJob;
}): Promise<string> {
  const { llm, field, candidate, job } = params;

  const direct = matchDeterministicAnswer(field, candidate);
  if (direct !== null && direct !== '') {
    if (field.options && field.options.length > 0) {
      return pickBestOption(direct, field.options);
    }
    return direct;
  }

  const optionsBlock =
    field.options && field.options.length > 0
      ? `Available options (you MUST pick one exact string from this list): ${JSON.stringify(
          field.options
        )}`
      : field.type === 'number'
      ? 'Expected format: plain integer/number string only (e.g. "3").'
      : 'Expected format: concise, truthful plain text.';

  const { data } = await llm.completeJson(
    [
      {
        role: 'system',
        content:
          'You fill out job application questions accurately using ONLY facts from the candidate profile. Never fabricate degrees, visa status, or years of experience. Return valid JSON: {"answer": string, "confidence": "high"|"medium"|"low"}.',
      },
      {
        role: 'user',
        content: `QUESTION/LABEL: "${field.label}" (type: ${field.type}, required: ${field.required})
${optionsBlock}

CANDIDATE PROFILE:
${JSON.stringify(candidate)}

TARGET JOB:
${job.title} at ${job.company} (${job.location})`,
      },
    ],
    FieldAnswerSchema,
    { temperature: 0.1, maxTokens: 300 }
  );

  if (field.options && field.options.length > 0) {
    return pickBestOption(data.answer, field.options);
  }
  return data.answer.trim();
}
