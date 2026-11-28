/**
 * Tests for mcpToolBridge — verifying namespacing, allowlist filtering,
 * and tool execution proxy.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildMcpToolsForPi, parseMcpToolName } from "../src/agents/pi/mcpToolBridge";
import type { McpClientManager, McpToolInfo, McpToolResult } from "../src/services/mcpClientManager";

// Minimal TypeBox stand-in (same pattern as piTools.test.ts)
const Type: any = new Proxy({}, {
    get: (_target, prop) => {
        if (prop === "Unsafe") return (schema: any) => schema;
        if (prop === "Object") return (shape: any, _opts?: any) => ({ __tb: "object", shape });
        if (prop === "String") return () => ({ __tb: "string" });
        if (prop === "Number") return () => ({ __tb: "number" });
        if (prop === "Boolean") return () => ({ __tb: "boolean" });
        if (prop === "Null") return () => ({ __tb: "null" });
        if (prop === "Array") return (items: any, opts?: any) => ({ __tb: "array", items, opts });
        if (prop === "Optional") return (inner: any) => ({ __tb: "optional", inner });
        if (prop === "Union") return (variants: any) => ({ __tb: "union", variants });
        if (prop === "Literal") return (value: any) => ({ __tb: "literal", value });
        if (prop === "Unknown") return () => ({ __tb: "unknown" });
        return (..._a: any[]) => ({});
    },
});

// ─── Mock McpClientManager ──────────────────────────────────────────────

class FakeManager {
    private servers = new Map<string, McpToolInfo[]>();
    private results = new Map<string, McpToolResult>();

    addServer(name: string, tools: McpToolInfo[]) {
        this.servers.set(name, tools);
    }

    setToolResult(serverName: string, toolName: string, result: McpToolResult) {
        this.results.set(`${serverName}/${toolName}`, result);
    }

    connectedServers(): string[] {
        return [...this.servers.keys()];
    }

    listTools(serverName?: string): McpToolInfo[] {
        if (serverName) return this.servers.get(serverName) ?? [];
        const all: McpToolInfo[] = [];
        for (const tools of this.servers.values()) all.push(...tools);
        return all;
    }

    async callTool(serverName: string, toolName: string, _args: Record<string, unknown>): Promise<McpToolResult> {
        const result = this.results.get(`${serverName}/${toolName}`);
        if (!result) throw new Error(`no mock result for ${serverName}/${toolName}`);
        return result;
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────

describe("mcpToolName / parseMcpToolName", () => {
    test("parses namespaced tool names back", () => {
        const parsed = parseMcpToolName("mcp__sample__ReadPages");
        assert.deepEqual(parsed, { serverName: "sample", toolName: "ReadPages" });
    });

    test("parseMcpToolName returns null for non-MCP names", () => {
        assert.equal(parseMcpToolName("read"), null);
        assert.equal(parseMcpToolName("spawn_branches"), null);
        assert.equal(parseMcpToolName("mcp__incomplete"), null);
    });
});

describe("buildMcpToolsForPi", () => {
    test("tool execute propagates isError from MCP result", async () => {
        const mgr = new FakeManager();
        mgr.addServer("sample", [
            { name: "fail_tool", inputSchema: {} },
        ]);
        mgr.setToolResult("sample", "fail_tool", {
            content: [{ type: "text", text: "access denied" }],
            isError: true,
        });

        const tools = buildMcpToolsForPi({ mcpManager: mgr as unknown as McpClientManager, Type });
        const result = await tools[0].execute("call-2", {});

        assert.equal(result.isError, true);
        assert.ok(result.content[0].text.includes("access denied"));
    });
});
