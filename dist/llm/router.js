import { buildProviders, ProviderRateLimitError } from './providers.js';
function stripJsonFences(raw) {
    const trimmed = raw.trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced)
        return fenced[1].trim();
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
        return trimmed.slice(firstBrace, lastBrace + 1);
    }
    return trimmed;
}
export class LLMRouter {
    providers;
    cooldownUntil = new Map();
    constructor(config) {
        this.providers = buildProviders(config);
    }
    async getAvailableProviders() {
        const results = [];
        for (const p of this.providers) {
            results.push({ name: p.name, model: p.model, ready: await p.isConfigured() });
        }
        return results;
    }
    async complete(messages, options = {}) {
        const errors = [];
        const now = Date.now();
        for (const provider of this.providers) {
            const blockedUntil = this.cooldownUntil.get(provider.name) ?? 0;
            if (blockedUntil > now) {
                continue;
            }
            if (!(await provider.isConfigured())) {
                continue;
            }
            try {
                return await provider.complete(messages, options);
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                errors.push(`${provider.name}: ${msg}`);
                if (err instanceof ProviderRateLimitError) {
                    // Put rate-limited free-tier provider on 60s cooldown and fail over cleanly.
                    this.cooldownUntil.set(provider.name, Date.now() + 60_000);
                }
            }
        }
        throw new Error(`All configured LLM providers failed or are unavailable.\n` +
            `Make sure Ollama is running (ollama serve) OR set at least one free-tier API key in .env.\n` +
            `Details:\n- ${errors.join('\n- ')}`);
    }
    async completeJson(messages, schema, options = {}) {
        let lastError = '';
        const promptMessages = [...messages];
        for (let attempt = 0; attempt < 2; attempt++) {
            const res = await this.complete(promptMessages, { ...options, jsonMode: true });
            try {
                const parsed = JSON.parse(stripJsonFences(res.content));
                const validated = schema.parse(parsed);
                return { data: validated, provider: res.provider, model: res.model };
            }
            catch (err) {
                lastError = err instanceof Error ? err.message : String(err);
                promptMessages.push({ role: 'assistant', content: res.content }, {
                    role: 'user',
                    content: `Your previous output failed JSON schema validation (${lastError}). Return ONLY valid JSON matching the requested schema.`,
                });
            }
        }
        throw new Error(`Failed to parse structured JSON from LLM: ${lastError}`);
    }
}
