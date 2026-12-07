import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
    OPENAI_COMPATIBLE_PROVIDER_ID as CUSTOM,
    getModelAttemptIds,
    getProviderEnvBindings,
    getProviderBaseUrl,
    listPiModels,
    normalizeProviderBaseUrl,
    providerBaseUrlFromEnv,
    resolvePiModel,
    resolveProviderModel,
} from "../src/agents/pi/piProviders";
import { resetModelDiscoveryForTests } from "../src/agents/pi/providerModelDiscovery";
import { setProviderBaseUrl, setProviderEnvBindings } from "../src/services/secrets";

// server.ts registers these at startup; discovery reads the key through them.
setProviderEnvBindings(getProviderEnvBindings());

const originalFetch = global.fetch;

afterEach(() => {
    global.fetch = originalFetch;
    resetModelDiscoveryForTests();
    setProviderBaseUrl(CUSTOM, null);
    delete process.env.OPENAI_COMPATIBLE_BASE_URL;
    delete process.env.OPENAI_COMPATIBLE_API_KEY;
});

test("the custom endpoint lists nothing and refuses turns until a base URL is set", async () => {
    let fetched = false;
    global.fetch = (async () => { fetched = true; return new Response("{}"); }) as typeof fetch;
    assert.equal(getProviderBaseUrl(CUSTOM), null);
    assert.deepEqual(await listPiModels(CUSTOM), []);
    assert.equal(fetched, false);
    await assert.rejects(resolvePiModel(CUSTOM, "some-model"), /base URL not configured/);
    await assert.rejects(resolveProviderModel(CUSTOM), /base URL not configured/);
});

test("the saved base URL lists the endpoint's /models with the saved key", async () => {
    setProviderBaseUrl(CUSTOM, "https://proxy.example.com/v1");
    process.env.OPENAI_COMPATIBLE_API_KEY = "sk-test";
    const calls: Array<{ url: string; auth?: string }> = [];
    global.fetch = (async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
        return new Response(JSON.stringify({ data: [{ id: "qwen3-coder", context_length: 262_144 }, { id: "glm-5.3" }] }));
    }) as typeof fetch;

    const models = await listPiModels(CUSTOM);
    assert.deepEqual(models.map((model) => model.model_id), ["qwen3-coder", "glm-5.3"]);
    assert.equal(models[0].context_window_tokens, 262_144);
    assert.equal(models[0].supportsReasoning, false);
    assert.deepEqual(calls, [{ url: "https://proxy.example.com/v1/models", auth: "Bearer sk-test" }]);

    const model = await resolvePiModel(CUSTOM, "qwen3-coder");
    assert.equal(model.api, "openai-completions");
    assert.equal(model.provider, CUSTOM);
    assert.equal(model.baseUrl, "https://proxy.example.com/v1");
    assert.equal(model.contextWindow, 262_144);
    assert.equal(model.reasoning, false);
    assert.deepEqual(model.compat, { supportsDeveloperRole: false, supportsStore: false, maxTokensField: "max_tokens" });
});

test("a model id the endpoint did not list still reaches it", async () => {
    process.env.OPENAI_COMPATIBLE_BASE_URL = "http://localhost:11434/v1/";
    global.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    assert.equal(getProviderBaseUrl(CUSTOM), "http://localhost:11434/v1");
    assert.equal(await resolveProviderModel(CUSTOM, "llama4:latest"), "llama4:latest");
    assert.deepEqual(getModelAttemptIds(CUSTOM, "llama4:latest"), ["llama4:latest"]);
    const model = await resolvePiModel(CUSTOM, "llama4:latest");
    assert.equal(model.baseUrl, "http://localhost:11434/v1");
    assert.equal(model.contextWindow, 128_000);
    await assert.rejects(resolveProviderModel(CUSTOM), /listed no models/);
});

test("the environment's base URL wins over the saved one", () => {
    setProviderBaseUrl(CUSTOM, "https://saved.example.com/v1");
    assert.equal(providerBaseUrlFromEnv(CUSTOM), false);
    process.env.OPENAI_COMPATIBLE_BASE_URL = "https://env.example.com/v1";
    assert.equal(providerBaseUrlFromEnv(CUSTOM), true);
    assert.equal(getProviderBaseUrl(CUSTOM), "https://env.example.com/v1");
});

test("only an absolute http(s) URL without credentials is saved", () => {
    assert.deepEqual(normalizeProviderBaseUrl(" https://aihubmix.com/v1/ "), { ok: true, baseUrl: "https://aihubmix.com/v1" });
    assert.equal(normalizeProviderBaseUrl("aihubmix.com/v1").ok, false);
    assert.equal(normalizeProviderBaseUrl("file:///etc/passwd").ok, false);
    assert.equal(normalizeProviderBaseUrl("https://user:sk@example.com/v1").ok, false);
    assert.equal(normalizeProviderBaseUrl("https://example.com/v1?key=sk").ok, false);
});

test("OpenCode Zen and Go serve pi-ai's catalog with per-model endpoints", async () => {
    const zen = await listPiModels("opencode");
    assert.ok(zen.some((model) => model.model_id === "claude-sonnet-5-5"));
    const go = await listPiModels("opencode-go");
    assert.ok(go.some((model) => model.model_id === "glm-5.3"));
    const model = await resolvePiModel("opencode-go", "glm-5.3");
    assert.match(model.baseUrl, /^https:\/\/opencode\.ai\/inference\/go\//);
});
