import fs from 'node:fs';
import path from 'node:path';
import { loadAppConfig, loadCandidate, loadFilters } from './config/schema.js';
import { LLMRouter } from './llm/router.js';
import { compileLatexToPdf, detectLatexCompiler } from './resume/compiler.js';
import { scoreJobMatch, tailorLatexResume } from './resume/tailor.js';
import { ApplicationTracker } from './storage/tracker.js';
import { ensureLinkedInLogin, launchPersistentBrowser } from './browser/session.js';
import { collectJobsForQuery } from './browser/linkedinSearch.js';
import { runLinkedInEasyApply } from './browser/easyApply.js';
import { runExternalApply } from './browser/externalApply.js';
import { collectJobsFromBoard, collectJobsFromCustomBoards } from './sources/multiSiteSearch.js';
import { waitForUserConfirmation } from './utils/prompt.js';
function sanitizeSlug(input) {
    return input
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60);
}
function matchesPriorityTitleKeyword(title, keywords) {
    for (const kw of keywords) {
        const escaped = kw.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!escaped)
            continue;
        if (new RegExp(`\\b${escaped}\\b`, 'i').test(title)) {
            return kw;
        }
    }
    return null;
}
async function cmdTestLlm() {
    const config = loadAppConfig();
    const llm = new LLMRouter(config);
    const providers = await llm.getAvailableProviders();
    console.log('Configured LLM providers (in priority order):');
    for (const p of providers) {
        console.log(`- ${p.name} (${p.model}): ${p.ready ? 'READY' : 'not configured / not running'}`);
    }
    const res = await llm.complete([
        { role: 'user', content: 'Reply with exactly: LLM_OK' },
    ]);
    console.log(`\nLive test succeeded via [${res.provider} / ${res.model}]: ${res.content}`);
}
async function cmdTestLatex() {
    const config = loadAppConfig();
    const detected = await detectLatexCompiler(config.latexCompiler);
    console.log(`Detected LaTeX compiler: ${detected ?? 'NONE'}`);
    const outDir = path.resolve('output/resumes/test-compile');
    fs.mkdirSync(outDir, { recursive: true });
    const copyPath = path.join(outDir, 'resume.tex');
    fs.copyFileSync(config.masterResumePath, copyPath);
    const compiled = await compileLatexToPdf(copyPath, config.latexCompiler);
    if (compiled.pdfPath) {
        console.log(`Compiled PDF successfully: ${compiled.pdfPath}`);
    }
    else {
        console.warn(`PDF compilation skipped/failed: ${compiled.error}`);
    }
}
async function cmdTailorOnly(jobDescPath) {
    const config = loadAppConfig();
    const candidate = loadCandidate(config.candidatePath);
    const llm = new LLMRouter(config);
    const description = jobDescPath && fs.existsSync(jobDescPath)
        ? fs.readFileSync(jobDescPath, 'utf8')
        : 'Looking for a Gen AI Engineer with Python, LangChain, LangGraph, RAG, vector databases, MCP, and FastAPI experience.';
    const fakeJob = {
        id: 'manual-test',
        url: 'https://example.com/job',
        title: 'Generative AI Engineer (Manual Tailor Test)',
        company: 'Target Company',
        location: candidate.personal.country || 'Remote',
        description,
        applyType: 'easy_apply',
    };
    const outDir = path.resolve('output/resumes/manual-test');
    const tailored = await tailorLatexResume({
        llm,
        masterResumePath: config.masterResumePath,
        candidate,
        job: fakeJob,
        outputDir: outDir,
    });
    console.log(`Tailored LaTeX written to: ${tailored.texPath} (via ${tailored.provider}/${tailored.model})`);
    const compiled = await compileLatexToPdf(tailored.texPath, config.latexCompiler);
    if (compiled.pdfPath) {
        console.log(`Tailored PDF ready: ${compiled.pdfPath}`);
    }
    else {
        console.warn(`LaTeX saved; PDF not compiled: ${compiled.error}`);
    }
}
async function cmdLogin() {
    const config = loadAppConfig();
    const filters = loadFilters(config.filtersPath);
    const context = await launchPersistentBrowser({ ...config, headless: false });
    try {
        const page = context.pages()[0] || (await context.newPage());
        if (filters.jobSources.includes('linkedin')) {
            await ensureLinkedInLogin(page, { ...config, headless: false });
        }
        const extraLogins = [
            { id: 'naukri', url: 'https://www.naukri.com/nlogin/login' },
            { id: 'indeed', url: 'https://in.indeed.com/' },
            { id: 'wellfound', url: 'https://wellfound.com/login' },
            { id: 'instahyre', url: 'https://www.instahyre.com/login/' },
        ].filter((site) => filters.jobSources.includes(site.id));
        if (extraLogins.length > 0) {
            for (const site of extraLogins) {
                await page.goto(site.url, { waitUntil: 'domcontentloaded' }).catch(() => { });
                await waitForUserConfirmation(`Optional: Sign in to ${site.id} in the browser if you have an account (cookies will be saved), or press ENTER to skip/continue.`);
            }
        }
        console.log('Browser sessions saved in:', config.browserProfileDir);
    }
    finally {
        await context.close();
    }
}
async function cmdRun() {
    const config = loadAppConfig();
    const filters = loadFilters(config.filtersPath);
    const candidate = loadCandidate(config.candidatePath);
    const llm = new LLMRouter(config);
    const tracker = new ApplicationTracker();
    const providers = await llm.getAvailableProviders();
    if (!providers.some((p) => p.ready)) {
        throw new Error('No LLM provider is ready. Start Ollama (`ollama serve`) or set a free API key (GROQ_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY) in .env.');
    }
    const context = await launchPersistentBrowser(config);
    try {
        const page = context.pages()[0] || (await context.newPage());
        if (filters.jobSources.includes('linkedin')) {
            await ensureLinkedInLogin(page, config);
        }
        const locations = filters.locations.length > 0 ? filters.locations : [filters.country];
        let appliedCount = 0;
        let instahyreChecked = false;
        const processJobs = async (jobs) => {
            for (const job of jobs) {
                if (appliedCount >= filters.maxApplicationsPerRun)
                    break;
                if (tracker.hasProcessed(job.id))
                    continue;
                const sourceLabel = job.source ?? 'linkedin';
                console.log(`\n[job][${sourceLabel}] Evaluating "${job.title}" at "${job.company}" (${job.applyType})`);
                const match = await scoreJobMatch(llm, job, candidate, filters);
                const priorityKw = matchesPriorityTitleKeyword(job.title, filters.alwaysApplyTitleKeywords);
                console.log(`[match] Score: ${match.score}/100 | Apply: ${match.shouldApply} | ${match.reason}`);
                if (priorityKw) {
                    console.log(`[match] Priority title keyword "${priorityKw}" matched in "${job.title}" — proceeding to apply.`);
                }
                else if (!match.shouldApply || match.score < filters.minMatchScore) {
                    tracker.record({
                        jobId: job.id,
                        source: sourceLabel,
                        url: job.url,
                        title: job.title,
                        company: job.company,
                        location: job.location,
                        applyType: job.applyType,
                        matchScore: match.score,
                        status: 'skipped',
                        reason: `Low match score (${match.score} < ${filters.minMatchScore}): ${match.reason}`,
                    });
                    continue;
                }
                const fallbackPdf = candidate.fallbackResumePdfPath && fs.existsSync(path.resolve(candidate.fallbackResumePdfPath))
                    ? path.resolve(candidate.fallbackResumePdfPath)
                    : null;
                let tailoredTexPath;
                let resumePdfPath = null;
                const skipTailoringForStrongBase = config.tailorResumeMode === 'off' ||
                    (config.tailorResumeMode === 'smart' &&
                        fallbackPdf !== null &&
                        match.score >= config.baseResumeScoreThreshold);
                if (skipTailoringForStrongBase && fallbackPdf) {
                    resumePdfPath = fallbackPdf;
                    console.log(`[resume] Strong match (${match.score} >= ${config.baseResumeScoreThreshold}) — using base resume PDF directly: ${resumePdfPath}`);
                }
                else {
                    // Tailor LaTeX resume for this specific job
                    const slug = `${job.id}-${sanitizeSlug(`${job.company}-${job.title}`)}`;
                    const outDir = path.resolve('output/resumes', slug);
                    const tailored = await tailorLatexResume({
                        llm,
                        masterResumePath: config.masterResumePath,
                        candidate,
                        job,
                        outputDir: outDir,
                    });
                    tailoredTexPath = tailored.texPath;
                    console.log(`[resume] Tailored .tex saved (${tailored.provider}/${tailored.model}): ${tailored.texPath}`);
                    const compiled = await compileLatexToPdf(tailored.texPath, config.latexCompiler);
                    resumePdfPath = compiled.pdfPath;
                    if (!resumePdfPath && fallbackPdf) {
                        resumePdfPath = fallbackPdf;
                        console.warn(`[resume] Using fallback PDF (${compiled.error}): ${resumePdfPath}`);
                    }
                    else if (resumePdfPath) {
                        console.log(`[resume] Compiled PDF (${compiled.compiler}): ${resumePdfPath}`);
                    }
                    else {
                        console.warn(`[resume] No PDF available (${compiled.error})`);
                    }
                }
                // Re-open job page cleanly before applying
                await page.goto(job.url, { waitUntil: 'domcontentloaded' });
                const outcome = job.applyType === 'easy_apply'
                    ? await runLinkedInEasyApply({
                        page,
                        llm,
                        candidate,
                        job,
                        resumePdfPath,
                        submitMode: config.submitMode,
                    })
                    : await runExternalApply({
                        context,
                        linkedinPage: page,
                        llm,
                        candidate,
                        job,
                        resumePdfPath,
                    });
                tracker.record({
                    jobId: job.id,
                    source: sourceLabel,
                    url: job.url,
                    title: job.title,
                    company: job.company,
                    location: job.location,
                    applyType: job.applyType,
                    matchScore: match.score,
                    status: outcome.status,
                    reason: outcome.reason,
                    tailoredTexPath,
                    tailoredPdfPath: resumePdfPath ?? undefined,
                });
                if (outcome.status === 'applied') {
                    appliedCount++;
                }
            }
        };
        if (filters.customCareerUrls.length > 0 && appliedCount < filters.maxApplicationsPerRun) {
            const customJobs = await collectJobsFromCustomBoards({
                page,
                filters,
                tracker,
                headless: config.headless,
                limit: (filters.maxApplicationsPerRun - appliedCount) * 2,
            });
            await processJobs(customJobs);
        }
        for (const keyword of filters.keywords) {
            for (const location of locations) {
                for (const source of filters.jobSources) {
                    if (appliedCount >= filters.maxApplicationsPerRun)
                        break;
                    if (source === 'instahyre') {
                        if (instahyreChecked)
                            continue;
                        instahyreChecked = true;
                        const jobs = await collectJobsFromBoard({
                            source: 'instahyre',
                            page,
                            keyword,
                            location,
                            filters,
                            tracker,
                            headless: config.headless,
                            limit: Math.min(3, filters.maxApplicationsPerRun - appliedCount),
                        });
                        await processJobs(jobs);
                        continue;
                    }
                    const remaining = filters.maxApplicationsPerRun - appliedCount;
                    const batchLimit = Math.min(3, remaining * 2);
                    const jobs = source === 'linkedin'
                        ? await collectJobsForQuery({
                            page,
                            keyword,
                            location,
                            filters,
                            tracker,
                            limit: batchLimit,
                        })
                        : await collectJobsFromBoard({
                            source,
                            page,
                            keyword,
                            location,
                            filters,
                            tracker,
                            headless: config.headless,
                            limit: batchLimit,
                        });
                    await processJobs(jobs);
                }
            }
        }
        console.log(`\n[done] Run complete. Applications completed in this run: ${appliedCount}`);
    }
    finally {
        await context.close();
    }
}
const command = process.argv[2] || 'run';
const arg = process.argv[3];
(async () => {
    switch (command) {
        case 'test-llm':
            await cmdTestLlm();
            break;
        case 'test-latex':
            await cmdTestLatex();
            break;
        case 'tailor':
            await cmdTailorOnly(arg);
            break;
        case 'login':
            await cmdLogin();
            break;
        case 'run':
            await cmdRun();
            break;
        default:
            console.error(`Unknown command "${command}". Use: run | login | test-llm | test-latex | tailor [job.txt]`);
            process.exitCode = 1;
    }
})().catch((err) => {
    console.error('\n[error]', err instanceof Error ? err.message : err);
    process.exitCode = 1;
});
