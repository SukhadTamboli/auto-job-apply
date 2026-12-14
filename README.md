# auto-job-apply
🤖 Free AI-powered job application automation for LinkedIn, Naukri, Wellfound &amp; more. Powered by Ollama, a free self-hosted LLM, eliminating expensive AI subscriptions and API costs. Automate your job search, save time, and apply smarter. 100% free, open-source, and easy to use!
# Unable to add node modules, so do "npm install first"
# LinkedIn Auto-Apply & LaTeX Resume Tailoring Agent

A free-to-run TypeScript + Playwright agent that searches LinkedIn jobs using your filters, tailors a LaTeX resume per job description, compiles it to PDF, and automates both **LinkedIn Easy Apply** and **External ATS sites** (Greenhouse, Lever, Ashby, Workday, etc.) with human-in-the-loop review before final submission.

## Architecture Overview

1. **Zero-Cost LLM Router (`src/llm/`)**
   - **Primary (Unlimited & Local)**: Self-hosted **Ollama** (`http://localhost:11434`, e.g., `qwen2.5:7b` or `llama3.1:8b`) — zero API cost, no token caps, and your resume stays on your machine.
   - **Automatic Free-Tier Fallbacks**: Optional hooks to **Groq**, **Google Gemini API (free tier)**, **OpenRouter (`:free` models)**, and **GitHub Models** with automatic 429 cooldown failover.
2. **LaTeX Resume Tailor & Compiler (`src/resume/`)**
   - Reads `resume/master_resume.tex` (or `master_resume.example.tex`) and rewrites tagged `% TAILOR_*_START` / `% TAILOR_*_END` blocks to match each job's keywords without inventing experience.
   - Compiles `.tex` → `.pdf` automatically using **Tectonic** (recommended) or **MiKTeX / TeX Live (`pdflatex` / `xelatex`)**.
3. **LinkedIn + External ATS Engine (`src/browser/`)**
   - Uses a persistent Chromium profile (`.browser-profile/`) so you only sign in once and handle any 2FA/CAPTCHA directly in the browser.
   - Scrapes LinkedIn jobs matching `config/filters.json`, scores fit with the LLM, runs Easy Apply modals, and follows external "Apply" links to parse and fill ATS forms.
   - Defaults to `SUBMIT_MODE=review` so you verify every filled application before submitting.

## Prerequisites & Free Setup (Windows)

### 1. Install Playwright Browser Binary
Dependencies (`node_modules`) are already installed. Download the Chromium browser Playwright uses:
```powershell
npx playwright install chromium
```

### 2. Set Up a Free LLM (Pick Local Ollama, Free Cloud APIs, or Both)
- **Option A (Recommended — Unlimited & Local): Install Ollama**
  1. Download and install from https://ollama.com/download/windows
  2. Pull a local model (8 GB+ RAM recommended for 7B; use `qwen2.5:3b` on 8 GB laptops if 7B feels slow):
     ```powershell
     ollama pull qwen2.5:7b
     ```
  3. Make sure Ollama is running (`ollama serve`, or the Ollama tray icon is active).
- **Option B: Free-Tier Cloud API Keys (Zero Local GPU/RAM Needed)**
  Copy `.env.example` to `.env` and add one or more free keys as automatic fallbacks:
  - **Groq** (`GROQ_API_KEY`): free tier at https://console.groq.com
  - **Google Gemini API** (`GEMINI_API_KEY`): free tier at https://aistudio.google.com
  - **OpenRouter** (`OPENROUTER_API_KEY`): free `:free` models at https://openrouter.ai
  - **GitHub Models** (`GITHUB_MODELS_TOKEN`): GitHub personal access token for free prototyping

### 3. Install a LaTeX Compiler (for PDF Resume Compilation)
- **Option A (Recommended — Lightweight): Tectonic**
  ```powershell
  winget install Tectonic.Tectonic
  ```
  (Or download from https://tectonic-typesetting.github.io/ and add to PATH.)
- **Option B: MiKTeX (`pdflatex`)** from https://miktex.org/download.
- *Fallback*: If you don't install LaTeX yet, the agent still creates tailored `.tex` files in `output/resumes/` and can attach `fallbackResumePdfPath` from `config/candidate.json`.

## Configuration

1. **Create `.env`**:
   ```powershell
   Copy-Item .env.example .env
   ```
   Edit `.env` to set your LLM preference (`OLLAMA_MODEL`, or free-tier API keys). Leave `LINKEDIN_EMAIL`/`LINKEDIN_PASSWORD` blank if you prefer logging in interactively once via `npm run login` (recommended).
2. **Create `config/filters.json`** (copy from `config/filters.example.json`):
   Set `country`, `locations`, `keywords`, `skills`, `experienceLevels`, `workplaceTypes`, `datePosted`, `minMatchScore`, and `maxApplicationsPerRun`.
3. **Create `config/candidate.json`** (copy from `config/candidate.example.json`):
   Fill in your contact details, work authorization, notice period, expected salary, and years per skill.
4. **Create `resume/master_resume.tex`** (copy from `resume/master_resume.example.tex`):
   Fill in your real resume while keeping the `% TAILOR_*_START` and `% TAILOR_*_END` markers so the agent knows which sections to tailor per job.

## First-Time Run Checklist

```powershell
# 1. Verify your LLM router (Ollama and/or free cloud APIs)
npm run test:llm

# 2. Verify LaTeX -> PDF compilation
npm run test:latex

# 3. Dry-run resume tailoring on a sample job description
npm run tailor

# 4. Sign in to LinkedIn once (saves session cookies in .browser-profile/)
npm run login

# 5. Start searching, tailoring, and applying (pauses before final submit by default)
npm run run
```

## How Review Mode Works
With `SUBMIT_MODE=review` (default in `.env.example`):
- For **LinkedIn Easy Apply**, the agent fills all steps, attaches the tailored PDF, and pauses right before clicking **Submit application** so you can inspect and confirm in the terminal/browser.
- For **External ATS sites** (Greenhouse, Lever, Ashby, Workday, etc.), the agent parses the form, fills fields, attaches the tailored PDF, and pauses for you to handle any custom questions, CAPTCHAs, or final submission.
