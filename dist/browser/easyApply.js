import fs from 'node:fs';
import { humanDelay, waitForUserConfirmation } from '../utils/prompt.js';
import { resolveFieldAnswer } from './formAnswering.js';
async function fillEasyApplyStep(params) {
    const { modal, llm, candidate, job, resumePdfPath } = params;
    // 1) Upload tailored PDF resume if a file input exists in this step
    if (resumePdfPath && fs.existsSync(resumePdfPath)) {
        const fileInputs = modal.locator('input[type="file"]');
        const fileCount = await fileInputs.count();
        for (let i = 0; i < fileCount; i++) {
            await fileInputs.nth(i).setInputFiles(resumePdfPath).catch(() => { });
            await humanDelay(700, 1200);
        }
    }
    // 2) Fill text / number / textarea inputs inside form elements
    const groups = modal.locator('.jobs-easy-apply-form-section__grouping, .fb-dash-form-element');
    const groupCount = await groups.count();
    for (let i = 0; i < groupCount; i++) {
        const group = groups.nth(i);
        const label = ((await group.locator('label, legend, span.t-14').first().textContent().catch(() => '')) || '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!label)
            continue;
        // Select dropdowns
        const select = group.locator('select').first();
        if ((await select.count()) > 0) {
            const current = await select.inputValue().catch(() => '');
            const options = await select.locator('option').allTextContents();
            const cleanOptions = options.map((o) => o.trim()).filter((o) => o && !/select an option/i.test(o));
            if ((!current || /select/i.test(current)) && cleanOptions.length > 0) {
                const answer = await resolveFieldAnswer({
                    llm,
                    field: { label, type: 'select', required: true, options: cleanOptions },
                    candidate,
                    job,
                });
                await select.selectOption({ label: answer }).catch(async () => {
                    await select.selectOption({ index: 1 }).catch(() => { });
                });
            }
            continue;
        }
        // Radio button fieldsets
        const radios = group.locator('input[type="radio"]');
        if ((await radios.count()) > 0) {
            const anyChecked = await group.locator('input[type="radio"]:checked').count();
            if (anyChecked === 0) {
                const radioLabels = await group.locator('label').allTextContents();
                const cleanOpts = radioLabels.map((o) => o.trim()).filter(Boolean);
                if (cleanOpts.length > 0) {
                    const answer = await resolveFieldAnswer({
                        llm,
                        field: { label, type: 'radio', required: true, options: cleanOpts },
                        candidate,
                        job,
                    });
                    const targetLabel = group.locator('label', { hasText: answer }).first();
                    if ((await targetLabel.count()) > 0) {
                        await targetLabel.click().catch(() => { });
                    }
                    else {
                        await group.locator('label').first().click().catch(() => { });
                    }
                }
            }
            continue;
        }
        // Text / number / textarea inputs
        const textInput = group.locator('input[type="text"], input[type="number"], input[type="tel"], input[type="email"], textarea').first();
        if ((await textInput.count()) > 0) {
            const val = (await textInput.inputValue().catch(() => '')).trim();
            if (!val) {
                const inputTypeAttr = (await textInput.getAttribute('type')) || 'text';
                const fieldType = inputTypeAttr === 'number'
                    ? 'number'
                    : (await textInput.evaluate((el) => el.tagName.toLowerCase())) === 'textarea'
                        ? 'textarea'
                        : 'text';
                const answer = await resolveFieldAnswer({
                    llm,
                    field: { label, type: fieldType, required: true },
                    candidate,
                    job,
                });
                await textInput.fill(answer);
            }
        }
    }
}
export async function runLinkedInEasyApply(params) {
    const { page, llm, candidate, job, resumePdfPath, submitMode } = params;
    const applyBtn = page
        .locator('.jobs-apply-button--top-card button, button.jobs-apply-button')
        .filter({ hasText: /easy apply/i })
        .first();
    if ((await applyBtn.count()) === 0) {
        return { status: 'failed', reason: 'Easy Apply button not found' };
    }
    await applyBtn.click();
    await humanDelay(1000, 1800);
    const modal = page.locator('.jobs-easy-apply-modal, div[role="dialog"]').first();
    if ((await modal.count()) === 0) {
        return { status: 'failed', reason: 'Easy Apply modal did not open' };
    }
    for (let step = 0; step < 12; step++) {
        await fillEasyApplyStep({ modal, llm, candidate, job, resumePdfPath });
        await humanDelay(500, 1000);
        const submitBtn = modal.locator('button[aria-label*="Submit application"], button:has-text("Submit application")').first();
        if ((await submitBtn.count()) > 0) {
            if (submitMode === 'review') {
                const choice = await waitForUserConfirmation(`Easy Apply ready for "${job.title}" at "${job.company}".\nReview the modal in the browser. Click Submit yourself or type "submit" to let the agent click it, or "skip" to discard:`);
                if (choice.toLowerCase() === 'submit') {
                    await submitBtn.click();
                    await humanDelay(1500, 2500);
                    return { status: 'applied' };
                }
                return {
                    status: choice.toLowerCase() === 'skip' ? 'failed' : 'applied',
                    reason: choice.toLowerCase() === 'skip' ? 'Skipped by user during review' : 'User reviewed/submitted',
                };
            }
            else {
                await submitBtn.click();
                await humanDelay(1500, 2500);
                return { status: 'applied' };
            }
        }
        const nextBtn = modal
            .locator('button[aria-label*="Continue to next step"], button[aria-label*="Review your application"], button:has-text("Next"), button:has-text("Review")')
            .first();
        if ((await nextBtn.count()) > 0) {
            await nextBtn.click();
            await humanDelay(900, 1600);
        }
        else {
            break;
        }
    }
    return { status: 'failed', reason: 'Exceeded Easy Apply steps or stuck on validation' };
}
