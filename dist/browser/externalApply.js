import fs from 'node:fs';
import { humanDelay, waitForUserConfirmation } from '../utils/prompt.js';
import { resolveFieldAnswer } from './formAnswering.js';
import { detectSecurityChallenge } from './session.js';
function detectAtsProvider(url) {
    const lower = url.toLowerCase();
    if (lower.includes('greenhouse.io'))
        return 'Greenhouse';
    if (lower.includes('lever.co'))
        return 'Lever';
    if (lower.includes('ashbyhq.com'))
        return 'Ashby';
    if (lower.includes('myworkdayjobs.com') || lower.includes('workday.com'))
        return 'Workday';
    if (lower.includes('smartrecruiters.com'))
        return 'SmartRecruiters';
    if (lower.includes('icims.com'))
        return 'iCIMS';
    return 'External ATS';
}
async function clickInitialApplyCtaIfNeeded(page) {
    const hasInputs = (await page.locator('form input, form textarea, form select').count()) > 2;
    if (hasInputs)
        return;
    const cta = page
        .locator('a, button')
        .filter({ hasText: /^\s*(apply|apply now|apply for this job|apply for job)\s*$/i })
        .first();
    if ((await cta.count()) > 0) {
        await cta.click().catch(() => { });
        await humanDelay(1500, 2500);
    }
}
async function extractFieldsFromFrame(frame) {
    return frame.evaluate(() => {
        const results = [];
        const elements = Array.from(document.querySelectorAll('input, textarea, select'));
        elements.forEach((el, idx) => {
            const htmlEl = el;
            const style = window.getComputedStyle(htmlEl);
            if (style.display === 'none' || style.visibility === 'hidden')
                return;
            const tag = el.tagName.toLowerCase();
            const inputType = (el.getAttribute('type') || 'text').toLowerCase();
            if (['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType))
                return;
            const id = el.getAttribute('id') || '';
            const name = el.getAttribute('name') || '';
            let labelText = '';
            if (id) {
                const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
                if (lbl)
                    labelText = lbl.textContent || '';
            }
            if (!labelText) {
                const parentLabel = el.closest('label');
                if (parentLabel)
                    labelText = parentLabel.textContent || '';
            }
            if (!labelText) {
                labelText =
                    el.getAttribute('aria-label') ||
                        el.getAttribute('placeholder') ||
                        el.closest('div, fieldset')?.querySelector('label, legend')?.textContent ||
                        name ||
                        '';
            }
            labelText = labelText.replace(/\s+/g, ' ').trim();
            if (!labelText)
                return;
            // Mark element with temporary data attribute for deterministic Playwright targeting
            const attrId = `autoapply-idx-${idx}`;
            el.setAttribute('data-autoapply-id', attrId);
            let options = [];
            let value = '';
            if (tag === 'select') {
                const sel = el;
                value = sel.value;
                options = Array.from(sel.options)
                    .map((o) => o.text.trim())
                    .filter((t) => t && !/^(select|choose|--)/i.test(t));
            }
            else if (tag === 'textarea') {
                value = el.value;
            }
            else {
                value = el.value;
            }
            results.push({
                selectorHint: `[data-autoapply-id="${attrId}"]`,
                tag,
                inputType,
                label: labelText,
                required: el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
                value,
                options,
            });
        });
        return results;
    });
}
async function fillExternalFrame(params) {
    const { frame, llm, candidate, job, resumePdfPath } = params;
    let filledCount = 0;
    // Upload resume PDF to file inputs matching resume/CV
    if (resumePdfPath && fs.existsSync(resumePdfPath)) {
        const fileInputs = frame.locator('input[type="file"]');
        const count = await fileInputs.count();
        for (let i = 0; i < count; i++) {
            const inp = fileInputs.nth(i);
            const hint = (`${await inp.getAttribute('name')} ${await inp.getAttribute('id')} ${await inp.getAttribute('aria-label')}`).toLowerCase();
            if (!hint.includes('cover')) {
                await inp.setInputFiles(resumePdfPath).catch(() => { });
                filledCount++;
                await humanDelay(600, 1100);
            }
        }
    }
    const fields = await extractFieldsFromFrame(frame);
    for (const field of fields) {
        if (field.inputType === 'file' || field.inputType === 'radio' || field.inputType === 'checkbox') {
            continue;
        }
        if (field.value && field.value.trim().length > 0) {
            continue;
        }
        const mappedType = field.tag === 'select'
            ? 'select'
            : field.tag === 'textarea'
                ? 'textarea'
                : field.inputType === 'number'
                    ? 'number'
                    : field.inputType === 'email'
                        ? 'email'
                        : field.inputType === 'tel'
                            ? 'tel'
                            : field.inputType === 'url'
                                ? 'url'
                                : 'text';
        const answer = await resolveFieldAnswer({
            llm,
            field: {
                label: field.label,
                type: mappedType,
                required: field.required,
                options: field.options.length > 0 ? field.options : undefined,
            },
            candidate,
            job,
        });
        if (!answer)
            continue;
        const locator = frame.locator(field.selectorHint).first();
        if (field.tag === 'select') {
            await locator.selectOption({ label: answer }).catch(async () => {
                await locator.selectOption({ index: 1 }).catch(() => { });
            });
        }
        else {
            await locator.fill(answer).catch(() => { });
        }
        filledCount++;
        await humanDelay(200, 450);
    }
    return filledCount;
}
export async function runExternalApply(params) {
    const { context, linkedinPage, llm, candidate, job, resumePdfPath } = params;
    const isLinkedInSource = !job.source || job.source === 'linkedin';
    let popup = null;
    if (isLinkedInSource) {
        const applyBtn = linkedinPage
            .locator('.jobs-apply-button--top-card button, button.jobs-apply-button, a.jobs-apply-button')
            .first();
        if ((await applyBtn.count()) === 0) {
            return { status: 'failed', reason: 'External Apply button not found' };
        }
        [popup] = await Promise.all([
            context.waitForEvent('page', { timeout: 8000 }).catch(() => null),
            applyBtn.click(),
        ]);
    }
    else {
        const alreadyHasForm = (await linkedinPage.locator('form input, form textarea, form select').count()) > 2;
        if (!alreadyHasForm) {
            const boardApplyBtn = linkedinPage
                .locator('button, a')
                .filter({ hasText: /\b(apply|apply now|apply on company site|i'?m interested)\b/i })
                .first();
            if ((await boardApplyBtn.count()) > 0) {
                [popup] = await Promise.all([
                    context.waitForEvent('page', { timeout: 8000 }).catch(() => null),
                    boardApplyBtn.click().catch(() => { }),
                ]);
            }
        }
    }
    const targetPage = popup ?? linkedinPage;
    await targetPage.waitForLoadState('domcontentloaded').catch(() => { });
    await humanDelay(1800, 3000);
    const atsName = detectAtsProvider(targetPage.url());
    console.log(`[external] Opened ${atsName}: ${targetPage.url()}`);
    if (await detectSecurityChallenge(targetPage)) {
        await waitForUserConfirmation(`${atsName} presented a login or verification challenge. Complete it in the browser, then press ENTER so the agent can parse and fill the form.`);
    }
    await clickInitialApplyCtaIfNeeded(targetPage);
    let totalFilled = 0;
    for (const frame of targetPage.frames()) {
        try {
            totalFilled += await fillExternalFrame({
                frame,
                llm,
                candidate,
                job,
                resumePdfPath,
            });
        }
        catch {
            // Ignore cross-origin inaccessible helper frames (e.g., analytics/captcha)
        }
    }
    const answer = await waitForUserConfirmation(`${atsName} form parsed & populated (${totalFilled} fields/files updated) for "${job.title}" at "${job.company}".\n` +
        `Please review all answers, complete any custom/multi-page questions or CAPTCHAs in the browser, and submit.\n` +
        `Type "applied" after submitting (or "skip" if you chose not to apply):`);
    if (popup && !popup.isClosed()) {
        await popup.close().catch(() => { });
    }
    if (answer.toLowerCase() === 'skip') {
        return { status: 'failed', reason: 'Skipped by user on external ATS review' };
    }
    return { status: 'applied', reason: `External ATS (${atsName}) completed with user review` };
}
