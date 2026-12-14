export class ProviderRateLimitError extends Error {
    constructor(provider, message) {
        super(`[${provider}] Rate limited: ${message}`);
        this.name = 'ProviderRateLimitError';
    }
}
async function fetchWithTimeout(url, init, timeoutMs = 90_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    }
    finally {
        clearTimeout(timer);
    }
}
export class OllamaProvider {
    name = 'ollama';
    model;
    baseUrl;
    constructor(baseUrl, model) {
        this.baseUrl = baseUrl;
        this.model = model;
    }
    async isConfigured() {
        try {
            const res = await fetchWithTimeout(`${this.baseUrl}/api/tags`, { method: 'GET' }, 3000);
            return res.ok;
        }
        catch {
            return false;
        }
    }
    async complete(messages, options = {}) {
        const body = {
            model: this.model,
            messages,
            stream: false,
            options: {
                temperature: options.temperature ?? 0.2,
                num_predict: options.maxTokens ?? 2048,
            },
        };
        if (options.jsonMode) {
            body.format = 'json';
        }
        const res = await fetchWithTimeout(`${this.baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`[ollama] HTTP ${res.status}: ${errText}`);
        }
        const data = (await res.json());
        const content = data.message?.content?.trim();
        if (!content) {
            throw new Error('[ollama] Empty response content');
        }
        return { content, provider: this.name, model: this.model };
    }
}
export class OpenAICompatibleProvider {
    name;
    model;
    endpoint;
    apiKey;
    extraHeaders;
    constructor(opts) {
        this.name = opts.name;
        this.endpoint = opts.endpoint;
        this.apiKey = opts.apiKey;
        this.model = opts.model;
        this.extraHeaders = opts.extraHeaders ?? {};
    }
    async isConfigured() {
        return Boolean(this.apiKey);
    }
    async complete(messages, options = {}) {
        const body = {
            model: this.model,
            messages,
            temperature: options.temperature ?? 0.2,
            max_tokens: options.maxTokens ?? 2048,
        };
        if (options.jsonMode) {
            body.response_format = { type: 'json_object' };
        }
        const res = await fetchWithTimeout(this.endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${this.apiKey}`,
                ...this.extraHeaders,
            },
            body: JSON.stringify(body),
        });
        if (res.status === 429) {
            throw new ProviderRateLimitError(this.name, await res.text());
        }
        if (!res.ok) {
            throw new Error(`[${this.name}] HTTP ${res.status}: ${await res.text()}`);
        }
        const data = (await res.json());
        const content = data.choices?.[0]?.message?.content?.trim();
        if (!content) {
            throw new Error(`[${this.name}] Empty response content`);
        }
        return { content, provider: this.name, model: this.model };
    }
}
export class GeminiFreeProvider {
    name = 'gemini';
    model;
    apiKey;
    constructor(apiKey, model) {
        this.apiKey = apiKey;
        this.model = model;
    }
    async isConfigured() {
        return Boolean(this.apiKey);
    }
    async complete(messages, options = {}) {
        const systemParts = messages
            .filter((m) => m.role === 'system')
            .map((m) => ({ text: m.content }));
        const contents = messages
            .filter((m) => m.role !== 'system')
            .map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
        }));
        const generationConfig = {
            temperature: options.temperature ?? 0.2,
            maxOutputTokens: options.maxTokens ?? 2048,
        };
        if (options.jsonMode) {
            generationConfig.responseMimeType = 'application/json';
        }
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
        const res = await fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
                contents,
                generationConfig,
            }),
        });
        if (res.status === 429) {
            throw new ProviderRateLimitError(this.name, await res.text());
        }
        if (!res.ok) {
            throw new Error(`[gemini] HTTP ${res.status}: ${await res.text()}`);
        }
        const data = (await res.json());
        const content = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
        if (!content) {
            throw new Error('[gemini] Empty response content');
        }
        return { content, provider: this.name, model: this.model };
    }
}
export function buildProviders(config) {
    const registry = {
        ollama: () => new OllamaProvider(config.ollamaBaseUrl, config.ollamaModel),
        groq: () => new OpenAICompatibleProvider({
            name: 'groq',
            endpoint: 'https://api.groq.com/openai/v1/chat/completions',
            apiKey: config.groqApiKey,
            model: config.groqModel,
        }),
        gemini: () => new GeminiFreeProvider(config.geminiApiKey, config.geminiModel),
        openrouter: () => new OpenAICompatibleProvider({
            name: 'openrouter',
            endpoint: 'https://openrouter.ai/api/v1/chat/completions',
            apiKey: config.openrouterApiKey,
            model: config.openrouterModel,
            extraHeaders: {
                'HTTP-Referer': 'http://localhost',
                'X-Title': 'LinkedIn Auto Apply Agent',
            },
        }),
        github: () => new OpenAICompatibleProvider({
            name: 'github',
            endpoint: 'https://models.inference.ai.azure.com/chat/completions',
            apiKey: config.githubModelsToken,
            model: config.githubModelsModel,
        }),
    };
    return config.llmProviders
        .map((name) => registry[name]?.())
        .filter((p) => Boolean(p));
}
