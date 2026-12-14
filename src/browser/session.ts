import fs from 'node:fs';
import { BrowserContext, chromium, Page } from 'playwright';
import { AppConfig } from '../config/schema.js';
import { humanDelay, waitForUserConfirmation } from '../utils/prompt.js';

export async function launchPersistentBrowser(config: AppConfig): Promise<BrowserContext> {
  fs.mkdirSync(config.browserProfileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(config.browserProfileDir, {
    headless: config.headless,
    viewport: { width: 1366, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });
  return context;
}

async function isLoggedIn(page: Page): Promise<boolean> {
  const url = page.url();
  if (url.includes('/feed') || url.includes('/jobs')) {
    const navMe = await page.locator('button[aria-label*="Me"], img.global-nav__me-photo').count();
    if (navMe > 0) return true;
  }
  return false;
}

export async function detectSecurityChallenge(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (
    url.includes('/checkpoint') ||
    url.includes('/challenge') ||
    url.includes('/authwall')
  ) {
    return true;
  }
  const captchaFrame = await page
    .locator('iframe[src*="captcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], iframe[src*="hcaptcha"]')
    .count();
  return captchaFrame > 0;
}

export async function ensureLinkedInLogin(page: Page, config: AppConfig): Promise<void> {
  await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded' });
  await humanDelay(1200, 2000);

  if (await isLoggedIn(page)) {
    console.log('[auth] LinkedIn session active.');
    return;
  }

  await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded' });
  await humanDelay(800, 1400);

  if (config.linkedinEmail && config.linkedinPassword) {
    const emailInput = page.locator('#username');
    const passInput = page.locator('#password');
    if ((await emailInput.count()) > 0 && (await passInput.count()) > 0) {
      await emailInput.fill(config.linkedinEmail);
      await humanDelay(300, 600);
      await passInput.fill(config.linkedinPassword);
      await humanDelay(300, 600);
      await page.locator('button[type="submit"]').click();
      await humanDelay(2500, 3500);
    }
  }

  if (await detectSecurityChallenge(page) || !(await isLoggedIn(page))) {
    if (config.headless) {
      throw new Error(
        'LinkedIn requires interactive login, 2FA, or CAPTCHA verification. Set HEADLESS=false in .env and run `npm run login` first.'
      );
    }
    await waitForUserConfirmation(
      'Please complete LinkedIn login / 2FA / verification in the browser window, then press ENTER here to continue.'
    );
  }
}
