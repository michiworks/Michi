import { describe, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { McpClientManager, mcpSubprocessEnvironment } from "../src/services/mcpClientManager";

// ─── Tests ──────────────────────────────────────────────────────────────

describe("McpClientManager", () => {
    let manager: McpClientManager;

    beforeEach(() => {
        manager = new McpClientManager();
    });

    test("callTool returns error for disconnected server", async () => {
        const result = await manager.callTool("missing", "tool", {});

        assert.equal(result.isError, true);
        assert.ok((result.content[0] as any).text?.includes("not connected"));
    });

    test("disconnect is safe for unknown server", async () => {
        await manager.disconnect("nonexistent"); // should not throw
    });

    test("dispose is idempotent", async () => {
        await manager.dispose();
        await manager.dispose(); // should not throw
    });
});

test("desktop MCP servers start without the backend's own environment; their own entries win", (t) => {
    const names = ["MICHI_CLOUD", "MICHI_REMOTE_TOKEN", "MICHI_DATA_DIR", "NODE_ENV", "MCP_HOST_CREDENTIAL"] as const;
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    t.after(() => {
        for (const name of names) {
            if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
        }
    });
    delete process.env.MICHI_CLOUD;
    Object.assign(process.env, { MICHI_REMOTE_TOKEN: "fixture-token", MICHI_DATA_DIR: "/fixture/data", NODE_ENV: "production", MCP_HOST_CREDENTIAL: "fixture-key" });
    const env = mcpSubprocessEnvironment({ serverName: "s", command: "s", env: { MICHI_DATA_DIR: "/server/data" } }, {});
    assert.deepEqual(names.filter((name) => name in env), ["MICHI_DATA_DIR", "MCP_HOST_CREDENTIAL"]);
    assert.equal(env.MICHI_DATA_DIR, "/server/data", "named by the server's configuration");
});

// ─── Remote (HTTP) servers ──────────────────────────────────────────────

import http from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { isHttpMcpConfig, type McpHttpServerConfig } from "../src/services/mcpClientManager";
import { log } from "../src/services/logger";

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders }

async function makeServer() {
    const { Server } = await import("@modelcontextprotocol/sdk/server/index.js");
    const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
    const { SSEServerTransport } = await import("@modelcontextprotocol/sdk/server/sse.js");
    const { ListToolsRequestSchema, CallToolRequestSchema } = await import("@modelcontextprotocol/sdk/types.js");
    return { Server, StreamableHTTPServerTransport, SSEServerTransport, ListToolsRequestSchema, CallToolRequestSchema };
}

async function startFixture(t: TestContext, mode: "streamable" | "legacy-sse", options: { hangDelete?: boolean } = {}) {
    const sdk = await makeServer();
    const seen: Seen[] = [];
    const sessions = new Map<string, InstanceType<typeof sdk.StreamableHTTPServerTransport>>();
    const sse = new Map<string, InstanceType<typeof sdk.SSEServerTransport>>();
    const build = () => {
        const server = new sdk.Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } });
        server.setRequestHandler(sdk.ListToolsRequestSchema, async () => ({ tools: [{ name: "echo", description: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] }));
        server.setRequestHandler(sdk.CallToolRequestSchema, async (req) => ({ content: [{ type: "text", text: `echo:${(req.params.arguments as { text?: string })?.text}` }] }));
        return server;
    };
    const readBody = (req: http.IncomingMessage) => new Promise<unknown>((resolve) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "null")); } catch { resolve(undefined); } });
    });
    const server = http.createServer(async (req, res) => {
        seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
        const url = new URL(req.url ?? "/", "http://x");
        if (mode === "legacy-sse") {
            if (req.method === "GET" && url.pathname === "/mcp") {
                const transport = new sdk.SSEServerTransport("/messages", res);
                sse.set(transport.sessionId, transport);
                await build().connect(transport);
                return;
            }
            if (req.method === "POST" && url.pathname === "/messages") {
                const transport = sse.get(url.searchParams.get("sessionId") ?? "");
                if (!transport) { res.writeHead(404).end(); return; }
                await transport.handlePostMessage(req, res, await readBody(req));
                return;
            }
            res.writeHead(404).end();
            return;
        }
        if (url.pathname !== "/mcp") { res.writeHead(404).end(); return; }
        if (req.headers["x-fixture-key"] !== "secret-value-123") { res.writeHead(401).end(); return; }
        if (options.hangDelete && req.method === "DELETE") return;
        const sid = req.headers["mcp-session-id"] as string | undefined;
        let transport = sid ? sessions.get(sid) : undefined;
        if (!transport) {
            const created: InstanceType<typeof sdk.StreamableHTTPServerTransport> = new sdk.StreamableHTTPServerTransport({
                sessionIdGenerator: () => `s-${sessions.size + 1}`,
                onsessioninitialized: (id) => { sessions.set(id, created); },
            });
            transport = created;
            await build().connect(created);
        }
        await transport.handleRequest(req, res, req.method === "POST" ? await readBody(req) : undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); });
    return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` };
}

function withEnv(t: TestContext, values: Record<string, string | undefined>) {
    const saved = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
    t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
    for (const [k, v] of Object.entries(values)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

test("HTTP MCP: connect lists tools, callTool works, headersFromEnv reaches the server, dispose ends the session", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined, FIXTURE_MCP_KEY: "secret-value-123" });
    const fixture = await startFixture(t, "streamable");
    const config: McpHttpServerConfig = { serverName: "remote", transport: "http", url: fixture.url, headersFromEnv: { "X-Fixture-Key": "FIXTURE_MCP_KEY" } };
    assert.ok(isHttpMcpConfig(config));
    const manager = new McpClientManager();
    t.after(() => manager.dispose());
    const { tools } = await manager.connect(config);
    assert.deepEqual(tools.map((tool) => tool.name), ["echo"]);
    const result = await manager.callTool("remote", "echo", { text: "hi" });
    assert.equal((result.content[0] as { text: string }).text, "echo:hi");
    assert.ok(fixture.seen.filter((r) => r.method === "POST").every((r) => r.headers["x-fixture-key"] === "secret-value-123"));
    await manager.dispose();
    assert.ok(fixture.seen.some((r) => r.method === "DELETE"), "session terminated");
});

test("HTTP MCP: cloud mode refuses before any network I/O", async (t) => {
    withEnv(t, { MICHI_CLOUD: "1", FIXTURE_MCP_KEY: "secret-value-123" });
    const fixture = await startFixture(t, "streamable");
    const manager = new McpClientManager({ ownerUserId: "u1", cloudEnvironment: { ownerUserId: "u1" } });
    t.after(() => manager.dispose());
    await assert.rejects(
        manager.connect({ serverName: "remote", transport: "http", url: fixture.url, headersFromEnv: { "X-Fixture-Key": "FIXTURE_MCP_KEY" } }),
        (err: Error & { code?: string }) => err.code === "MCP_CLOUD_POLICY_REQUIRED",
    );
    assert.equal(fixture.seen.length, 0);
});

test("HTTP MCP: a missing header variable names the variable, and logs carry no header value or query", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined, FIXTURE_MCP_KEY: "secret-value-123", FIXTURE_MCP_MISSING: undefined });
    const fixture = await startFixture(t, "streamable");
    const lines: string[] = [];
    for (const level of ["debug", "info", "warn", "error"] as const) {
        const original = log[level];
        log[level] = ((stage: string, msg: string, meta?: unknown) => { lines.push(`${stage} ${msg} ${JSON.stringify(meta ?? {})}`); }) as typeof log[typeof level];
        t.after(() => { log[level] = original; });
    }
    const manager = new McpClientManager();
    t.after(() => manager.dispose());
    await assert.rejects(
        manager.connect({ serverName: "remote", transport: "http", url: `${fixture.url}?token=querysecret`, headersFromEnv: { "X-Fixture-Key": "FIXTURE_MCP_MISSING" } }),
        (err: Error) => err.message.includes("FIXTURE_MCP_MISSING") && !err.message.includes("secret-value-123"),
    );
    await manager.connect({ serverName: "ok", transport: "http", url: `${fixture.url}?token=querysecret`, headersFromEnv: { "X-Fixture-Key": "FIXTURE_MCP_KEY" } });
    const logged = lines.join("\n");
    assert.ok(logged.includes("127.0.0.1"), "connection is logged");
    assert.ok(!logged.includes("secret-value-123"));
    assert.ok(!logged.includes("querysecret"));
});

test("HTTP MCP: a server that 404s the streamable POST falls back once to legacy SSE", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined });
    const fixture = await startFixture(t, "legacy-sse");
    const manager = new McpClientManager();
    t.after(() => manager.dispose());
    const { tools } = await manager.connect({ serverName: "legacy", transport: "http", url: fixture.url, headers: { "X-Static": "1" } });
    assert.deepEqual(tools.map((tool) => tool.name), ["echo"]);
    assert.equal(fixture.seen.filter((r) => r.method === "POST" && r.url === "/mcp").length, 1, "one streamable attempt");
    assert.ok(fixture.seen.some((r) => r.method === "GET" && r.url === "/mcp" && r.headers["x-static"] === "1"), "SSE stream carries the headers");
    const result = await manager.callTool("legacy", "echo", { text: "sse" });
    assert.equal((result.content[0] as { text: string }).text, "echo:sse");
});

test("HTTP MCP: aborting during connect rejects and leaves no pending connection", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined });
    const hang = http.createServer(() => { /* never answers */ });
    await new Promise<void>((resolve) => hang.listen(0, "127.0.0.1", resolve));
    t.after(() => { hang.closeAllConnections(); return new Promise<void>((resolve) => hang.close(() => resolve())); });
    const manager = new McpClientManager();
    const controller = new AbortController();
    const config: McpHttpServerConfig = { serverName: "slow", transport: "http", url: `http://127.0.0.1:${(hang.address() as AddressInfo).port}/mcp` };
    const attempt = manager.connect(config, controller.signal);
    setTimeout(() => controller.abort(new Error("stop")), 100);
    await assert.rejects(attempt);
    assert.equal(manager.isConnected("slow"), false);
    await manager.dispose();
    assert.equal((manager as unknown as { pendingConnections: Set<unknown> }).pendingConnections.size, 0);
});


test("HTTP MCP: a session DELETE the server never answers does not poison dispose()", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined, FIXTURE_MCP_KEY: "secret-value-123" });
    const fixture = await startFixture(t, "streamable", { hangDelete: true });
    const manager = new McpClientManager();
    await manager.connect({ serverName: "remote", transport: "http", url: fixture.url, headersFromEnv: { "X-Fixture-Key": "FIXTURE_MCP_KEY" } });
    const started = Date.now();
    await manager.dispose();
    assert.ok(Date.now() - started < 4_000, `dispose took ${Date.now() - started} ms`);
    assert.ok(fixture.seen.some((r) => r.method === "DELETE"));
    assert.equal((manager as unknown as { cleanupError?: unknown }).cleanupError, undefined);
});

test("HTTP MCP: a header value with an embedded newline is rejected without echoing the value", async (t) => {
    withEnv(t, { MICHI_CLOUD: undefined, FIXTURE_MCP_TOKEN: "Bearer s3cr3t-token\nline2" });
    const manager = new McpClientManager();
    t.after(() => manager.dispose());
    for (const config of [
        { serverName: "x", transport: "http" as const, url: "https://127.0.0.1:1/mcp", headersFromEnv: { Authorization: "FIXTURE_MCP_TOKEN" } },
        { serverName: "x", transport: "http" as const, url: "https://127.0.0.1:1/mcp", headers: { Authorization: "Bearer s3cr3t-token\nline2" } },
    ]) {
        await assert.rejects(manager.connect(config), (err: Error) => {
            assert.match(err.message, /Authorization/);
            if ("headersFromEnv" in config) assert.match(err.message, /FIXTURE_MCP_TOKEN/);
            assert.ok(!err.message.includes("s3cr3t"), err.message);
            return true;
        });
    }
});
