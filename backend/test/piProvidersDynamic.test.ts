import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

const originalFetch = global.fetch;
const piAiModule = require("../src/agents/pi/piAi") as {
  loadPiAi: () => Promise<unknown>;
};
const originalLoadPiAi = piAiModule.loadPiAi;
const discovery = require("../src/agents/pi/providerModelDiscovery") as typeof import("../src/agents/pi/providerModelDiscovery");

afterEach(() => {
  global.fetch = originalFetch;
  piAiModule.loadPiAi = originalLoadPiAi;
  discovery.resetModelDiscoveryForTests();
  delete process.env.MICHI_MODEL_DISCOVERY;
});

test('Pi model catalogs preserve SDK model-specific effort capabilities', async () => {
  const actual = await originalLoadPiAi() as { getSupportedThinkingLevels: (model: unknown) => string[] };
  piAiModule.loadPiAi = async () => ({
    getSupportedThinkingLevels: actual.getSupportedThinkingLevels,
    getModels: () => [
      { id: 'plain', name: 'Plain', reasoning: false },
      { id: 'thinking', name: 'Thinking', reasoning: true, thinkingLevelMap: { xhigh: 'xhigh', max: 'max', minimal: null } },
    ],
  });
  const { listPiModels } = require('../src/agents/pi/piProviders') as typeof import('../src/agents/pi/piProviders');
  const models = await listPiModels('openai');
  assert.equal(models[0].supportsReasoning, false);
  assert.deepEqual(models[0].supportedReasoningLevels, []);
  assert.deepEqual(models[1].supportedReasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(models[1].defaultReasoning, 'high');
});

test("returns a safe OpenRouter descriptor when the live catalog is unavailable", async () => {
  piAiModule.loadPiAi = async () => ({ getModel: () => undefined });
  global.fetch = async () => {
    throw new Error("offline");
  };

  const { resolvePiModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");
  const model = await resolvePiModel("openrouter", "vendor/new-model");

  assert.equal(model.id, "vendor/new-model");
  assert.equal(model.contextWindow, 128_000);
  assert.equal(model.maxTokens, 16_384);
  assert.equal(model.pricingKnown, false);
});

test('OpenRouter distinguishes missing or invalid catalog prices from an explicit zero', async () => {
  piAiModule.loadPiAi = async () => ({ getModel: () => undefined });
  global.fetch = async () => Response.json({ data: [
    { id: 'unknown', pricing: { prompt: '0' } },
    { id: 'invalid', pricing: { prompt: '', completion: '1' } },
    { id: 'free', pricing: { prompt: '0', completion: '0' } },
  ] });
  const { resolvePiModel } = await import('../src/agents/pi/piProviders');
  for (const [id, known] of [['unknown', false], ['invalid', false], ['free', true]] as const) {
    assert.equal((await resolvePiModel('openrouter', id)).pricingKnown, known, id);
  }
});

test('OpenRouter Argon has only its supported effort levels and retains live limits and pricing', async () => {
  const actual: any = await originalLoadPiAi();
  piAiModule.loadPiAi = async () => ({ getModel: () => undefined, getSupportedThinkingLevels: actual.getSupportedThinkingLevels });
  global.fetch = async () => new Response(JSON.stringify({ data: [{ id: 'google/gemini-4-argon', name: 'Google: Gemini 4 Argon', context_length: 1_048_576,
    pricing: { prompt: '0.000002', completion: '0.00001' }, top_provider: { max_completion_tokens: 65_536 }, supported_parameters: ['reasoning'] }] }));
  const { listPiModels, resolvePiModel } = require('../src/agents/pi/piProviders');
  const models = await listPiModels('openrouter');
  assert.deepEqual(models[0].supportedReasoningLevels, ['low', 'medium', 'high']);
  assert.equal(models[0].defaultReasoning, 'medium');
  const model = await resolvePiModel('openrouter', 'google/gemini-4-argon');
  assert.deepEqual(actual.getSupportedThinkingLevels(model), ['low', 'medium', 'high']);
  assert.equal(model.maxTokens, 65_536);
  assert.equal(model.cost.input, 2);
});

test("Cerebras follows its live catalog: a new model is listed and runs, and offline the SDK list answers", async () => {
  const { listPiModels, resolvePiModel, resolveProviderModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");
  global.fetch = async (url: unknown) => {
    if (String(url).startsWith("https://pi.dev/")) return new Response("not found", { status: 404 });
    assert.equal(String(url), "https://api.cerebras.ai/v1/models");
    return Response.json({ data: [{ id: "gpt-oss-120b" }, { id: "vendor-new-model" }] });
  };
  const ids = (await listPiModels("cerebras")).map((m) => m.model_id);
  assert.ok(ids.includes("gpt-oss-120b"));
  assert.ok(ids.includes("vendor-new-model"), "the live catalog adds the new id");
  assert.equal(await resolveProviderModel("cerebras", "vendor-new-model"), "vendor-new-model");
  const model = await resolvePiModel("cerebras", "vendor-new-model");
  assert.equal(model.id, "vendor-new-model");
  assert.equal(model.provider, "cerebras");
  assert.equal(model.baseUrl, "https://api.cerebras.ai/v1");

  discovery.resetModelDiscoveryForTests();
  global.fetch = async () => { throw new Error("offline"); };
  const offline = (await listPiModels("cerebras")).map((m) => m.model_id);
  assert.ok(offline.includes("gpt-oss-120b"));
  assert.ok(!offline.includes("vendor-new-model"));
  assert.equal((await resolvePiModel("cerebras", "vendor-new-model")).id, "vendor-new-model", "a chosen model still runs when the catalogs are unreachable");
});

test("DeepSeek's default is its floating alias and survives an offline catalog", async () => {
  global.fetch = async () => { throw new Error("offline"); };
  const { getProviderInfo, listPiModels, resolvePiModel, resolveProviderModel, selectDefaultModelId } =
    require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");

  assert.equal(selectDefaultModelId(getProviderInfo("deepseek")!), "deepseek-chat");

  const models = await listPiModels("deepseek");
  assert.equal(models[0].model_id, "deepseek-chat", "the default must be in the catalog or /agent/models sanitizes it away");
  assert.ok(models.some((m) => m.model_id === "deepseek-v4-pro"), "the pinned entry stays selectable");

  assert.equal(await resolveProviderModel("deepseek"), "deepseek-chat");
  assert.equal(await resolveProviderModel("deepseek", "deepseek-v4-pro"), "deepseek-v4-pro", "an explicit pin wins");

  const alias = await resolvePiModel("deepseek", "deepseek-chat");
  assert.equal(alias.id, "deepseek-chat");
  assert.equal(alias.api, "openai-completions");
  assert.equal(alias.baseUrl, "https://api.deepseek.com");
  assert.equal(alias.contextWindow, 1_000_000, "descriptor comes from the pinned template");
});

test("a model released after pi-ai published its catalog is listed, selectable and resolvable", async () => {
  global.fetch = async (url: unknown) => {
    if (String(url).startsWith("https://pi.dev/")) return new Response("not found", { status: 404 });
    assert.equal(String(url), "https://api.deepseek.com/models");
    return new Response(JSON.stringify({ data: [{ id: "deepseek-v4.1", created: 1_760_000_000 }] }));
  };
  const { listPiModels, resolvePiModel, resolveProviderModel } =
    require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");

  const models = await listPiModels("deepseek");
  assert.ok(models.some((m) => m.model_id === "deepseek-v4.1"), "live catalog adds the new id");
  assert.equal(await resolveProviderModel("deepseek", "deepseek-v4.1"), "deepseek-v4.1");

  const resolved = await resolvePiModel("deepseek", "deepseek-v4.1");
  assert.equal(resolved.id, "deepseek-v4.1");
  assert.equal(resolved.baseUrl, "https://api.deepseek.com");
});

test("pi.dev's catalog lists and resolves a release newer than the installed pi-ai", async () => {
  const seen: string[] = [];
  global.fetch = async (url: unknown) => {
    seen.push(String(url));
    if (String(url) !== "https://pi.dev/api/models/providers/vercel-ai-gateway?types=chat") {
      return new Response("not found", { status: 404 });
    }
    return new Response(JSON.stringify([
      { id: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214", api: "anthropic-messages",
        baseUrl: "https://ai-gateway.vercel.sh", provider: "vercel-ai-gateway", reasoning: true, input: ["text", "image"],
        cost: { input: 0.25, output: 1, cacheRead: 0.005, cacheWrite: 0 }, contextWindow: 1_048_576, maxTokens: 262_144, type: "chat" },
      { id: "deepseek/deepseek-v4.1-flash", name: "Renamed upstream", api: "anthropic-messages",
        baseUrl: "https://ai-gateway.vercel.sh", reasoning: true, input: ["text"], contextWindow: 1, maxTokens: 1 },
      { id: "vendor/image-model", api: "openai-images", baseUrl: "https://ai-gateway.vercel.sh", type: "image" },
    ]));
  };
  const { listPiModels, resolvePiModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");

  const models = await listPiModels("vercel-ai-gateway");
  const added = models.find((m) => m.model_id === "deepseek/deepseek-v4.1-flash-1214");
  assert.ok(added, "the published release is listed");
  assert.equal(added.supportsReasoning, true);
  assert.ok(added.supportedReasoningLevels?.includes("high"));
  assert.notEqual(added.imageInput, false, "image input comes from the published row");
  assert.equal(models.find((m) => m.model_id === "deepseek/deepseek-v4.1-flash")?.model_name, "DeepSeek V4.1 Flash",
    "the installed catalog keeps its own entry");
  assert.ok(!models.some((m) => m.model_id === "vendor/image-model"), "only chat rows are listed");

  const resolved = await resolvePiModel("vercel-ai-gateway", "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(resolved.api, "anthropic-messages");
  assert.equal(resolved.baseUrl, "https://ai-gateway.vercel.sh");
  assert.equal(resolved.provider, "vercel-ai-gateway");
  assert.equal(resolved.maxTokens, 262_144);
  assert.equal(seen.filter((url) => url.startsWith("https://pi.dev/")).length, 1, "list and resolve share one download");
});

test("discovery speaks each provider dialect, caches the answer and names the secret in a header", async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  global.fetch = async (url: unknown, init: any) => {
    seen.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(JSON.stringify({
      models: [
        { name: "models/gemini-3.9-pro", displayName: "Gemini 3.9 Pro", inputTokenLimit: 2_000_000, outputTokenLimit: 65_536, supportedGenerationMethods: ["generateContent"] },
        { name: "models/text-embedding-9", supportedGenerationMethods: ["embedContent"] },
      ],
    }));
  };

  const models = await discovery.discoverProviderModels({
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    dialect: "gemini",
    apiKey: "test-key",
  });

  assert.deepEqual(models?.map((m) => m.id), ["gemini-3.9-pro"], "non-generating models are dropped");
  assert.equal(models?.[0].contextWindow, 2_000_000);
  assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/models");
  assert.equal(seen[0].headers["x-goog-api-key"], "test-key");

  await discovery.discoverProviderModels({
    provider: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    dialect: "gemini",
    apiKey: "test-key",
  });
  assert.equal(seen.length, 1, "the second read is served from cache");
});

test("a provider without a live catalog leaves the static list alone", async () => {
  global.fetch = async () => new Response("nope", { status: 404 });
  assert.equal(await discovery.discoverProviderModels({
    provider: "zai",
    baseUrl: "https://api.z.ai/api/paas/v4",
    dialect: "openai",
  }), null);

  const models = await listPiModelsForTest("deepseek");
  assert.ok(models.some((m) => m.model_id === "deepseek-v4-pro"));
  assert.ok(models.some((m) => m.model_id === "deepseek-chat"));
});

test("a hanging live endpoint cannot block the catalog read", async () => {
  global.fetch = () => new Promise<Response>(() => { /* never settles */ });
  const started = Date.now();
  const models = await listPiModelsForTest("deepseek");
  assert.ok(Date.now() - started < 5_000, "the read answers within the discovery budget");
  assert.equal(models[0].model_id, "deepseek-chat");
  assert.ok(models.some((m) => m.model_id === "deepseek-v4-pro"));
});

test("MICHI_MODEL_DISCOVERY=0 keeps the catalog static and offline", async () => {
  process.env.MICHI_MODEL_DISCOVERY = "0";
  let calls = 0;
  global.fetch = async () => { calls += 1; throw new Error("must not be called"); };

  const models = await listPiModelsForTest("deepseek");

  assert.equal(calls, 0);
  assert.ok(models.some((m) => m.model_id === "deepseek-chat"));
  assert.equal(models[0].model_id, "deepseek-chat");
});

function listPiModelsForTest(provider: string) {
  const { listPiModels } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");
  return listPiModels(provider);
}

const openRouterRow = { id: 'vendor/live-model', name: 'Live', context_length: 200_000,
  pricing: { prompt: '0.000001', completion: '0.000002' }, architecture: { input_modalities: ['text', 'image'] } };

test("MICHI_MODEL_DISCOVERY=0 keeps OpenRouter static and offline too", async () => {
  process.env.MICHI_MODEL_DISCOVERY = "0";
  let calls = 0;
  global.fetch = async () => { calls += 1; throw new Error("must not be called"); };
  const { resolvePiModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");

  const models = await listPiModelsForTest("openrouter");
  const model = await resolvePiModel("openrouter", "vendor/brand-new");

  assert.equal(calls, 0);
  assert.ok(models.length > 0, "the static catalog answers");
  assert.equal(model.id, "vendor/brand-new");
});

test("a hanging OpenRouter catalog blocks neither the list nor a turn", async () => {
  global.fetch = () => new Promise<Response>(() => { /* never settles */ });
  const { resolvePiModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");
  const started = Date.now();
  const models = await listPiModelsForTest("openrouter");
  const model = await resolvePiModel("openrouter", "vendor/brand-new");
  assert.ok(Date.now() - started < 5_000, "both answer within the discovery budget");
  assert.ok(models.length > 0);
  assert.equal(model.contextWindow, 128_000, "a turn starts on the safe descriptor");
});

test("concurrent OpenRouter reads share one download, and a failure is not retried for a minute", async () => {
  let calls = 0;
  global.fetch = async () => { calls += 1; return new Response(JSON.stringify({ data: [openRouterRow] })); };
  const [first, second] = await Promise.all([listPiModelsForTest("openrouter"), listPiModelsForTest("openrouter")]);
  assert.equal(calls, 1);
  assert.deepEqual(first.map((m) => m.model_id), ["vendor/live-model"]);
  assert.deepEqual(second.map((m) => m.model_id), ["vendor/live-model"]);

  discovery.resetModelDiscoveryForTests();
  calls = 0;
  global.fetch = async () => { calls += 1; return new Response("busy", { status: 503 }); };
  await listPiModelsForTest("openrouter");
  await listPiModelsForTest("openrouter");
  const { resolvePiModel } = require("../src/agents/pi/piProviders") as typeof import("../src/agents/pi/piProviders");
  await resolvePiModel("openrouter", "vendor/brand-new");
  assert.equal(calls, 1);
});

test("a live catalog is read again only after an hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let calls = 0;
  const read = () => discovery.discoverCatalog("test-catalog", async () => { calls += 1; return [{ id: "model" }]; });
  await read();
  t.mock.timers.tick(59 * 60_000);
  await read();
  assert.equal(calls, 1);
  t.mock.timers.tick(60_000);
  await read();
  assert.equal(calls, 2);
});

test("the catalog timeout covers the whole read, body included", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let aborted = false;
  const pending = discovery.discoverCatalog("test-catalog", (signal) => new Promise<unknown[] | null>((_resolve, reject) => {
    signal.addEventListener("abort", () => { aborted = true; reject(new Error("aborted")); });
  }), 8_000);
  t.mock.timers.tick(7_999);
  await Promise.resolve();
  assert.equal(aborted, false);
  t.mock.timers.tick(1);
  assert.equal(await pending, null);
  assert.equal(aborted, true);
});
