import crypto from 'node:crypto';
import { Page } from 'playwright';
import { JobFilters, JobSource } from '../config/schema.js';
import { detectSecurityChallenge } from '../browser/session.js';
import { ScrapedJob } from '../resume/tailor.js';
import { ApplicationTracker } from '../storage/tracker.js';
import { humanDelay, waitForUserConfirmation } from '../utils/prompt.js';

export function isExcludedJob(title: string, company: string, filters: JobFilters): boolean {
  const tLower = title.toLowerCase();
  const cLower = company.toLowerCase();
  if (filters.excludeCompanies.some((c) => cLower.includes(c.toLowerCase()))) return true;
  if (filters.excludeTitleKeywords.some((k) => tLower.includes(k.toLowerCase()))) return true;
  return false;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function hashId(prefix: string, url: string): string {
  const digest = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
  return `${prefix}-${digest}`;
}

function getIndeedBaseUrl(country: string): string {
  const c = country.trim().toLowerCase();
  if (c === 'india') return 'https://in.indeed.com';
  if (c === 'united kingdom' || c === 'uk') return 'https://uk.indeed.com';
  if (c === 'canada') return 'https://ca.indeed.com';
  if (c === 'australia') return 'https://au.indeed.com';
  if (c === 'germany') return 'https://de.indeed.com';
  return 'https://www.indeed.com';
}

function matchesAnyKeywordOrPriority(title: string, filters: JobFilters): boolean {
  const tLower = title.toLowerCase();
  for (const kw of [...filters.keywords, ...filters.alwaysApplyTitleKeywords]) {
    const clean = kw.trim().toLowerCase();
    if (!clean) continue;
    if (clean.length <= 3) {
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(title)) return true;
    } else if (tLower.includes(clean)) {
      return true;
    }
  }
  return false;
}

async function pauseIfChallengeOrAuth(page: Page, siteName: string, headless: boolean): Promise<void> {
  const url = page.url().toLowerCase();
  const hasChallenge =
    (await detectSecurityChallenge(page)) ||
    url.includes('cloudflare') ||
    url.includes('/login') ||
    url.includes('/signin');

  if (!hasChallenge) return;
  if (headless) {
    throw new Error(`${siteName} requires login or verification. Set HEADLESS=false in .env to solve it interactively.`);
  }
  await waitForUserConfirmation(
    `${siteName} showed a login or verification screen in the browser. Complete it, then press ENTER to continue scraping.`
  );
}

interface CandidateStub {
  id: string;
  url: string;
  title: string;
  company: string;
  location: string;
}

async function hydrateJobsFromStubs(params: {
  page: Page;
  source: string;
  stubs: CandidateStub[];
  filters: JobFilters;
  tracker: ApplicationTracker;
  descriptionSelectors: string[];
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, source, stubs, filters, tracker, descriptionSelectors, limit } = params;
  const jobs: ScrapedJob[] = [];
  const seen = new Set<string>();

  for (const stub of stubs) {
    if (jobs.length >= limit) break;
    if (!stub.url || !stub.title || seen.has(stub.id) || tracker.hasProcessed(stub.id)) continue;
    if (isExcludedJob(stub.title, stub.company, filters)) continue;
    seen.add(stub.id);

    try {
      await page.goto(stub.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await humanDelay(1000, 1800);

      let description = '';
      for (const sel of descriptionSelectors) {
        const text = (await page.locator(sel).first().textContent().catch(() => '')) || '';
        if (text.trim().length > 80) {
          description = text.replace(/\s+/g, ' ').trim();
          break;
        }
      }
      if (!description) {
        description = ((await page.locator('main, body').first().textContent().catch(() => '')) || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 5000);
      }

      jobs.push({
        id: stub.id,
        source,
        url: stub.url,
        title: stub.title,
        company: stub.company || 'Unknown Company',
        location: stub.location || filters.country,
        description,
        applyType: 'external',
      });
    } catch (err) {
      console.warn(`[${source}] Failed to read job "${stub.title}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return jobs;
}

async function searchNaukri(params: {
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, keyword, location, filters, tracker, headless, limit } = params;
  const isRemote = location.toLowerCase().includes('remote');
  const url = isRemote
    ? `https://www.naukri.com/${slugify(keyword)}-work-from-home-jobs-in-${slugify(filters.country)}`
    : `https://www.naukri.com/${slugify(keyword)}-jobs-in-${slugify(location)}`;
  console.log(`[naukri] Searching: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await humanDelay(1800, 2800);
  await pauseIfChallengeOrAuth(page, 'Naukri', headless);

  const stubs = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.srp-jobtuple-wrapper, article.jobTuple, div[data-job-id]'));
    return cards.slice(0, 20).map((card) => {
      const link = card.querySelector('a.title, a[title]') as HTMLAnchorElement | null;
      const comp = card.querySelector('a.comp-name, a.subTitle, .comp-dtls-wrap a');
      const loc = card.querySelector('.locWdth, .loc-wrap, span[title]');
      const jobId = card.getAttribute('data-job-id') || '';
      const href = link?.href || '';
      return {
        id: jobId ? `naukri-${jobId}` : '',
        url: href,
        title: (link?.textContent || '').trim(),
        company: (comp?.textContent || 'Unknown Company').trim(),
        location: (loc?.textContent || '').trim(),
      };
    });
  });

  const normalized = stubs
    .filter((s) => s.url && s.title)
    .map((s) => ({ ...s, id: s.id || hashId('naukri', s.url) }));

  return hydrateJobsFromStubs({
    page,
    source: 'naukri',
    stubs: normalized,
    filters,
    tracker,
    descriptionSelectors: ['.styles_JDC__dang-inner-html__h0K4t', '.job-desc', 'section.job-desc'],
    limit,
  });
}

async function searchIndeed(params: {
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, keyword, location, filters, tracker, headless, limit } = params;
  const baseUrl = getIndeedBaseUrl(filters.country);
  const fromage = filters.datePosted === 'past_24h' ? '1' : filters.datePosted === 'past_month' ? '30' : '7';
  const indeedLoc = location.toLowerCase().includes('remote') ? 'Remote' : location;
  const url = `${baseUrl}/jobs?q=${encodeURIComponent(keyword)}&l=${encodeURIComponent(indeedLoc)}&fromage=${fromage}`;
  console.log(`[indeed] Searching: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await humanDelay(1800, 2800);
  await pauseIfChallengeOrAuth(page, 'Indeed', headless);

  const stubs = await page.evaluate((host) => {
    const cards = Array.from(document.querySelectorAll('div.job_seen_beacon, td.resultContent'));
    return cards.slice(0, 20).map((card) => {
      const link = card.querySelector('h2.jobTitle a, a[data-jk]') as HTMLAnchorElement | null;
      const jk = link?.getAttribute('data-jk') || '';
      const comp = card.querySelector('[data-testid="company-name"], .companyName');
      const loc = card.querySelector('[data-testid="text-location"], .companyLocation');
      const href = jk ? `${host}/viewjob?jk=${jk}` : link?.href || '';
      return {
        id: jk ? `indeed-${jk}` : '',
        url: href,
        title: (link?.textContent || '').trim(),
        company: (comp?.textContent || 'Unknown Company').trim(),
        location: (loc?.textContent || '').trim(),
      };
    });
  }, baseUrl);

  const normalized = stubs
    .filter((s) => s.url && s.title)
    .map((s) => ({ ...s, id: s.id || hashId('indeed', s.url) }));

  return hydrateJobsFromStubs({
    page,
    source: 'indeed',
    stubs: normalized,
    filters,
    tracker,
    descriptionSelectors: ['#jobDescriptionText', '.jobsearch-JobComponent-description'],
    limit,
  });
}

async function searchWellfound(params: {
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, keyword, location, filters, tracker, headless, limit } = params;
  const wellfoundLoc = location.toLowerCase().includes('remote') ? 'remote' : slugify(location);
  const url = `https://wellfound.com/role/l/${slugify(keyword)}/${wellfoundLoc}`;
  console.log(`[wellfound] Searching: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await humanDelay(1800, 2800);
  await pauseIfChallengeOrAuth(page, 'Wellfound', headless);

  const stubs = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a[href*="/jobs/"]')) as HTMLAnchorElement[];
    return links.slice(0, 25).map((a) => {
      const card = a.closest('div[data-test], div.styles_component__') || a.parentElement;
      const companyEl = card?.querySelector('h2, a[href*="/company/"]');
      return {
        id: '',
        url: a.href,
        title: (a.textContent || '').trim(),
        company: (companyEl?.textContent || 'Startup on Wellfound').trim(),
        location: '',
      };
    });
  });

  const normalized = stubs
    .filter((s) => s.url && s.title.length > 3)
    .map((s) => ({ ...s, id: hashId('wellfound', s.url) }));

  return hydrateJobsFromStubs({
    page,
    source: 'wellfound',
    stubs: normalized,
    filters,
    tracker,
    descriptionSelectors: ['div[class*="description"]', 'main'],
    limit,
  });
}

async function searchFoundit(params: {
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, keyword, location, filters, tracker, headless, limit } = params;
  const url = `https://www.foundit.in/srp/results?query=${encodeURIComponent(keyword)}&locations=${encodeURIComponent(location)}`;
  console.log(`[foundit] Searching: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await humanDelay(1800, 2800);
  await pauseIfChallengeOrAuth(page, 'Foundit', headless);

  const stubs = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('div.cardContainer, div.srpResultCard'));
    return cards.slice(0, 20).map((card) => {
      const link = card.querySelector('.jobTitle a, a[href*="/job/"]') as HTMLAnchorElement | null;
      const comp = card.querySelector('.companyName, a[href*="/company/"]');
      const loc = card.querySelector('.details .loc, .cardBody .loc');
      return {
        id: '',
        url: link?.href || '',
        title: (link?.textContent || '').trim(),
        company: (comp?.textContent || 'Unknown Company').trim(),
        location: (loc?.textContent || '').trim(),
      };
    });
  });

  const normalized = stubs
    .filter((s) => s.url && s.title)
    .map((s) => ({ ...s, id: hashId('foundit', s.url) }));

  return hydrateJobsFromStubs({
    page,
    source: 'foundit',
    stubs: normalized,
    filters,
    tracker,
    descriptionSelectors: ['.jobDescription', '#jobDescription', 'main'],
    limit,
  });
}

async function searchInstahyre(params: {
  page: Page;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, filters, tracker, headless, limit } = params;
  const url = 'https://www.instahyre.com/candidate/opportunities/?matching=true';
  console.log(`[instahyre] Checking matching opportunities: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await humanDelay(1800, 2800);
  await pauseIfChallengeOrAuth(page, 'Instahyre', headless);

  const stubs = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.employer-row, div[ng-repeat*="opportunity"]'));
    return cards.slice(0, 25).map((card) => {
      const link = card.querySelector('a[href*="/job-"]') as HTMLAnchorElement | null;
      const titleEl = card.querySelector('.employer-job-name, .job-title, a[href*="/job-"]');
      const compEl = card.querySelector('.employer-name, .company-name');
      const locEl = card.querySelector('.job-locations, .location');
      return {
        id: '',
        url: link?.href || '',
        title: (titleEl?.textContent || '').trim(),
        company: (compEl?.textContent || 'Company on Instahyre').trim(),
        location: (locEl?.textContent || '').trim(),
      };
    });
  });

  const normalized = stubs
    .filter((s) => s.url && s.title && matchesAnyKeywordOrPriority(s.title, filters))
    .map((s) => ({ ...s, id: hashId('instahyre', s.url) }));

  return hydrateJobsFromStubs({
    page,
    source: 'instahyre',
    stubs: normalized,
    filters,
    tracker,
    descriptionSelectors: ['.job-description', '.opportunity-description', 'main'],
    limit,
  });
}

export async function collectJobsFromCustomBoards(params: {
  page: Page;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, filters, tracker, headless, limit } = params;
  const allJobs: ScrapedJob[] = [];

  for (const boardUrl of filters.customCareerUrls) {
    if (allJobs.length >= limit) break;
    console.log(`[custom] Scanning career board: ${boardUrl}`);
    try {
      await page.goto(boardUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await humanDelay(1500, 2400);
      await pauseIfChallengeOrAuth(page, boardUrl, headless);

      const stubs = await page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('a[href]')) as HTMLAnchorElement[];
        return links
          .filter((a) => {
            const href = a.href.toLowerCase();
            return (
              href.includes('/jobs/') ||
              href.includes('/job/') ||
              href.includes('gh_jid=') ||
              href.includes('lever.co/') ||
              href.includes('ashbyhq.com/')
            );
          })
          .slice(0, 60)
          .map((a) => ({
            id: '',
            url: a.href,
            title: (a.textContent || '').replace(/\s+/g, ' ').trim(),
            company: window.location.hostname.replace(/^www\./, ''),
            location: '',
          }));
      });

      const matching = stubs
        .filter((s) => s.title.length > 3 && matchesAnyKeywordOrPriority(s.title, filters))
        .map((s) => ({ ...s, id: hashId('custom', s.url) }));

      const hydrated = await hydrateJobsFromStubs({
        page,
        source: 'custom',
        stubs: matching,
        filters,
        tracker,
        descriptionSelectors: ['#content', '.posting', '.job-description', 'main'],
        limit: limit - allJobs.length,
      });
      allJobs.push(...hydrated);
    } catch (err) {
      console.warn(`[custom] Failed to scan ${boardUrl}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return allJobs;
}

export async function collectJobsFromBoard(params: {
  source: Exclude<JobSource, 'linkedin'>;
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  headless: boolean;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { source, page, keyword, location, filters, tracker, headless, limit } = params;
  try {
    switch (source) {
      case 'naukri':
        return await searchNaukri({ page, keyword, location, filters, tracker, headless, limit });
      case 'indeed':
        return await searchIndeed({ page, keyword, location, filters, tracker, headless, limit });
      case 'wellfound':
        return await searchWellfound({ page, keyword, location, filters, tracker, headless, limit });
      case 'foundit':
        return await searchFoundit({ page, keyword, location, filters, tracker, headless, limit });
      case 'instahyre':
        return await searchInstahyre({ page, filters, tracker, headless, limit });
    }
  } catch (err) {
    console.warn(`[${source}] Search failed for "${keyword}" in "${location}": ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
