import { Page } from 'playwright';
import { JobFilters } from '../config/schema.js';
import { ScrapedJob } from '../resume/tailor.js';
import { isExcludedJob } from '../sources/multiSiteSearch.js';
import { ApplicationTracker } from '../storage/tracker.js';
import { humanDelay } from '../utils/prompt.js';

const EXP_CODE_MAP: Record<string, string> = {
  internship: '1',
  entry: '2',
  associate: '3',
  mid_senior: '4',
  director: '5',
  executive: '6',
};

const WORKPLACE_CODE_MAP: Record<string, string> = {
  onsite: '1',
  remote: '2',
  hybrid: '3',
};

const DATE_CODE_MAP: Record<string, string> = {
  past_24h: 'r86400',
  past_week: 'r604800',
  past_month: 'r2592000',
};

export function buildSearchUrl(keyword: string, location: string, filters: JobFilters): string {
  const params = new URLSearchParams();
  params.set('keywords', keyword);

  const isCountryRemote =
    location.trim().toLowerCase() === `${filters.country.trim().toLowerCase()} remote` ||
    location.trim().toLowerCase() === 'remote';
  params.set('location', isCountryRemote ? filters.country : location);

  const expCodes = filters.experienceLevels.map((e) => EXP_CODE_MAP[e]).filter(Boolean);
  if (expCodes.length > 0) params.set('f_E', expCodes.join(','));

  const wtCodes = isCountryRemote
    ? ['2']
    : filters.workplaceTypes.map((w) => WORKPLACE_CODE_MAP[w]).filter(Boolean);
  if (wtCodes.length > 0) params.set('f_WT', wtCodes.join(','));

  const dateCode = DATE_CODE_MAP[filters.datePosted];
  if (dateCode) params.set('f_TPR', dateCode);

  if (filters.easyApplyOnly) {
    params.set('f_AL', 'true');
  }

  return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
}

export async function collectJobsForQuery(params: {
  page: Page;
  keyword: string;
  location: string;
  filters: JobFilters;
  tracker: ApplicationTracker;
  limit: number;
}): Promise<ScrapedJob[]> {
  const { page, keyword, location, filters, tracker, limit } = params;
  const searchUrl = buildSearchUrl(keyword, location, filters);
  console.log(`[search] Navigating: ${keyword} @ ${location}`);

  await page.goto(searchUrl, { waitUntil: 'domcontentloaded' });
  await humanDelay(2000, 3200);

  // Scroll the left results pane to load cards
  const listContainer = page.locator('.jobs-search-results-list, .scaffold-layout__list').first();
  if ((await listContainer.count()) > 0) {
    for (let i = 0; i < 4; i++) {
      await listContainer.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await humanDelay(700, 1200);
    }
  }

  const cardLocator = page.locator('li[data-occludable-job-id], div.job-card-container[data-job-id]');
  const cardCount = await cardLocator.count();
  console.log(`[search] Found ${cardCount} job cards on page.`);

  const jobs: ScrapedJob[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < cardCount && jobs.length < limit; i++) {
    const card = cardLocator.nth(i);
    const jobId =
      (await card.getAttribute('data-occludable-job-id')) ||
      (await card.getAttribute('data-job-id')) ||
      '';
    if (!jobId || seenIds.has(jobId) || tracker.hasProcessed(jobId)) continue;
    seenIds.add(jobId);

    await card.scrollIntoViewIfNeeded();
    await card.click();
    await humanDelay(1200, 2000);

    const title = (
      (await page
        .locator('.job-details-jobs-unified-top-card__job-title, h1.t-24, h2.t-24')
        .first()
        .textContent()) || ''
    ).trim();

    const company = (
      (await page
        .locator('.job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name')
        .first()
        .textContent()) || ''
    ).trim();

    const jobLocation = (
      (await page
        .locator('.job-details-jobs-unified-top-card__primary-description-container')
        .first()
        .textContent()) || location
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!title || isExcludedJob(title, company, filters)) continue;

    const description = (
      (await page
        .locator('#job-details, .jobs-description__content, .jobs-box__html-content')
        .first()
        .textContent()) || ''
    )
      .replace(/\s+/g, ' ')
      .trim();

    const applyBtn = page
      .locator('.jobs-apply-button--top-card button, button.jobs-apply-button')
      .first();
    const applyBtnText = ((await applyBtn.textContent().catch(() => '')) || '').toLowerCase();
    const hasApplyBtn = (await applyBtn.count()) > 0;

    let applyType: ScrapedJob['applyType'] = 'unknown';
    if (hasApplyBtn) {
      applyType = applyBtnText.includes('easy apply') ? 'easy_apply' : 'external';
    }

    if (applyType === 'external' && !filters.includeExternalSites) continue;
    if (applyType === 'unknown') continue;

    jobs.push({
      id: jobId,
      source: 'linkedin',
      url: `https://www.linkedin.com/jobs/view/${jobId}/`,
      title,
      company: company || 'Unknown Company',
      location: jobLocation,
      description,
      applyType,
    });
  }

  return jobs;
}
