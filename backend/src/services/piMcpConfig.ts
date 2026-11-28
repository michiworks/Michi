/**
 * piMcpConfig — reads MCP server definitions for the Pi runtime.
 *
 * Configuration sources (evaluated in order, all additive):
 *
 *   1. `config.json` under `MICHI_CONFIG_DIR` (default `~/.michi`)
 *      → `piMcpServers` array
 *   2. `MICHI_PI_MCP_SERVERS` env var — JSON array or comma-separated
 *      shorthand commands (e.g. "sample-mcp,sample-docs-mcp")
 *
 * Each entry matches the McpServerConfig shape from mcpClientManager.ts.
 * When shorthand (bare command name) is used, the serverName is derived
 * by stripping a trailing "-mcp" suffix: "sample-mcp" → "sample".
 */
import path from "path";
import type { McpServerConfig, McpStdioServerConfig } from "./mcpClientManager";
import { getMichiConfigPaths } from './configPaths';
import { readJsonConfig } from './jsonConfigStore';

const { configPath: CONFIG_PATH } = getMichiConfigPaths();

/**
 * Derive a short server name from a command.
 * "sample-mcp" → "sample", "/usr/bin/sample-docs-mcp" → "sample-docs"
 */
function commandToServerName(command: string): string {
    const base = path.basename(command);
    return base.endsWith("-mcp") ? base.slice(0, -4) : base;
}

function parseShorthand(s: string): McpStdioServerConfig {
    const command = s.trim();
    return { serverName: commandToServerName(command), command };
}

function parseHttpUrl(value: unknown): URL | null {
    if (typeof value !== "string") return null;
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (url.username || url.password) return null;
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return url;
    return null;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const out = Object.fromEntries(Object.entries(value).filter((kv): kv is [string, string] => typeof kv[1] === "string"));
    return Object.keys(out).length ? out : undefined;
}

function normalizeHttpEntry(e: Record<string, unknown>): McpServerConfig | null {
    if (typeof e.command === "string" && e.command) return null;
    const url = parseHttpUrl(e.url);
    if (!url) return null;
    return {
        serverName: typeof e.serverName === "string" && e.serverName ? e.serverName : url.hostname,
        transport: "http",
        url: url.href,
        headers: stringRecord(e.headers),
        headersFromEnv: stringRecord(e.headersFromEnv),
    };
}

function normalizeEntry(entry: unknown): McpServerConfig | null {
    if (typeof entry === "string") return parseShorthand(entry);
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const kind = e.type ?? e.transport;
    if (kind === "http" || kind === "streamable-http") return normalizeHttpEntry(e);
    if (e.url !== undefined && typeof e.command === "string") return null;
    if (typeof e.command !== "string" || e.command.length === 0) return null;
    return {
        serverName: typeof e.serverName === "string" && e.serverName
            ? e.serverName
            : commandToServerName(e.command),
        command: e.command,
        args: Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === "string") : undefined,
        env: e.env && typeof e.env === "object" && !Array.isArray(e.env)
            ? e.env as Record<string, string>
            : undefined,
        cwd: typeof e.cwd === "string" ? e.cwd : undefined,
    };
}

/**
 * Read MCP server configs for Pi. Returns an empty array when nothing is
 * configured — callers should skip MCP initialization entirely in that case.
 *
 * De-duplicates by serverName; later entries (env) override earlier (disk).
 */
export function readPiMcpServers(): McpServerConfig[] {
    const byName = new Map<string, McpServerConfig>();

    // Only a missing file is an empty configuration. Corrupt/unreadable files
    // must reach PiSession's MCP setup warning, rather than starting unconfigured servers.
    const raw = readJsonConfig(CONFIG_PATH) ?? {};
    if (raw.piMcpServers !== undefined && !Array.isArray(raw.piMcpServers)) {
        throw Object.assign(new Error('piMcpServers must be an array'), { code: 'MCP_CONFIG_INVALID' });
    }
    for (const entry of raw.piMcpServers ?? []) {
        const cfg = normalizeEntry(entry);
        if (cfg) byName.set(cfg.serverName, cfg);
    }

    // Source 2: MICHI_PI_MCP_SERVERS env var
    const envVal = process.env.MICHI_PI_MCP_SERVERS?.trim();
    if (envVal) {
        // JSON-looking input must not become an executable shorthand after
        // a syntax failure. Keep the diagnostic free of credential-bearing input.
        if (envVal.startsWith('[') || envVal.startsWith('{')) {
            let parsed: unknown;
            try { parsed = JSON.parse(envVal); } catch {
                throw Object.assign(new Error('MICHI_PI_MCP_SERVERS must contain a valid JSON array or command shorthand'), { code: 'MCP_CONFIG_INVALID' });
            }
            if (!Array.isArray(parsed)) throw Object.assign(new Error('MICHI_PI_MCP_SERVERS JSON must be an array'), { code: 'MCP_CONFIG_INVALID' });
            for (const entry of parsed) {
                const cfg = normalizeEntry(entry);
                if (cfg) byName.set(cfg.serverName, cfg);
            }
        } else {
            for (const cmd of envVal.split(",")) {
                if (cmd.trim()) {
                    const cfg = parseShorthand(cmd);
                    byName.set(cfg.serverName, cfg);
                }
            }
        }
    }

    return [...byName.values()];
}
