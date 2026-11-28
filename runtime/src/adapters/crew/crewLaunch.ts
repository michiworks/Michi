import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpLaunch } from "../kiro/acpClient";
import type { RuntimeAvailability } from "../../contract/types";
import { isRunnableFile } from "../../core/executableLookup";
import { CREW_APP_VERSION, crewAppNeedsSync } from './crewAppVersion';

/** Kiro Crew app the adapter authenticates as. */
export const DEFAULT_CREW_APP = "michi-crew-runtime";

export interface CrewLaunchResolution {
    launch: AcpLaunch | null;
    /** Why no launch resolved; set only when `launch` is null. */
    detail?: string;
}

/** The Crew App Michi runs as, and where Kiro Crew keeps it. */
export interface CrewAppLocation {
    /** Kiro Crew home (Michi: KIROCREW_HOME). Default ~/.kiro/crew. */
    kirocrewHome?: string;
    /** The Crew App (Michi: MICHI_CREW_APP). Default michi-crew-runtime. */
    appName?: string;
}

/**
 * Where the Crew adapter and App are. Michi's factory reads them from its
 * environment each time it resolves the adapter or checks availability.
 */
export interface CrewAdapterOptions extends CrewAppLocation {
    /**
     * An executable taking the adapter argv (Michi: MICHI_CREW_ACP_BIN). When
     * set it wins outright; a bad value is reported rather than skipped.
     */
    acpBinOverride?: string;
    /** Bundled adapter next to the bundled server.js. */
    bundledScript?: string;
    /** Adapter entry in the source tree (dev loop under ts-node). */
    sourceMain?: string;
}

function adapterArgs(model?: string): string[] {
    return ["acp", "--agent-engine", "v2", ...(model ? ["--model", model] : [])];
}

function isFile(file: string): boolean {
    try { return fs.statSync(file).isFile(); } catch { return false; }
}

function resolveTsNodeRegister(): string | null {
    try { return require.resolve("ts-node/register"); } catch { return null; }
}

/**
 * Resolve how to start the Kiro Crew ACP adapter, in order:
 *   1. `acpBinOverride` (MICHI_CREW_ACP_BIN): an executable taking the adapter
 *      argv. When set it wins outright; a bad value is reported rather than
 *      silently skipped.
 *   2. The bundled `crewAcp.js` next to this module, run by this Node binary.
 *   3. The source `acp/main.ts`, run by this Node binary under ts-node.
 * The adapter inherits Michi's environment unchanged (KIROCREW_HOME and
 * MICHI_CREW_APP included).
 */
export function resolveCrewAcpLaunchDetailed(locations: CrewAdapterOptions): CrewLaunchResolution {
    const override = locations.acpBinOverride?.trim();
    if (override) {
        if (!isRunnableFile(override)) {
            return { launch: null, detail: `MICHI_CREW_ACP_BIN=${override} is not an executable file` };
        }
        return { launch: { bin: override, args: adapterArgs } };
    }
    const bundledScript = locations.bundledScript ?? path.join(__dirname, "crewAcp.js");
    if (isFile(bundledScript)) {
        return { launch: { bin: process.execPath, args: (model) => [bundledScript, ...adapterArgs(model)] } };
    }
    const sourceMain = locations.sourceMain ?? path.join(__dirname, "acp", "main.ts");
    if (isFile(sourceMain)) {
        const register = resolveTsNodeRegister();
        if (register) {
            return {
                launch: {
                    bin: process.execPath,
                    args: (model) => ["--require", register, sourceMain, ...adapterArgs(model)],
                },
            };
        }
    }
    return {
        launch: null,
        detail: `Kiro Crew ACP adapter not found (set MICHI_CREW_ACP_BIN, or build ${bundledScript})`,
    };
}

export function resolveCrewAcpLaunch(locations: CrewAdapterOptions): AcpLaunch | null {
    return resolveCrewAcpLaunchDetailed(locations).launch;
}

export function crewAppName(app: CrewAppLocation): string {
    return app.appName?.trim() || DEFAULT_CREW_APP;
}

/**
 * `<KIROCREW_HOME or ~/.kiro/crew>/apps/<app>/.app_secret`, the secret Kiro
 * Crew 0.12 and older exchange. 0.13 never reads it (crewOwner.ts). Path only.
 */
export function crewAppSecretPath(app: CrewAppLocation): string {
    return path.join(crewAppDir(app), ".app_secret");
}

/** The Gateway Michi talks to: CREW_GATEWAY_URL, else loopback on KIROCREW_PORT (default 5476). */
export function crewGatewayUrl(env: { gatewayUrl?: string; port?: string }): string {
    return env.gatewayUrl?.trim() || `http://127.0.0.1:${env.port?.trim() || "5476"}`;
}

/** Kiro Crew's home: KIROCREW_HOME, else ~/.kiro/crew. */
export function crewHomeDir(app: CrewAppLocation): string {
    return app.kirocrewHome?.trim() || path.join(os.homedir(), ".kiro", "crew");
}

function crewAppDir(app: CrewAppLocation): string {
    return path.join(crewHomeDir(app), "apps", crewAppName(app));
}

/**
 * Kiro Crew 0.13 and newer (the ones that seal app secrets under
 * `member-records/app-secrets`) let an App mint tokens only once an owner's
 * enable is recorded at `host-exec-grants/<app>`, and an App enabled before
 * 0.13 has no such record. Presence checks only; nothing is read.
 */
function crewReconnectRequired(app: CrewAppLocation): boolean {
    const home = crewHomeDir(app);
    try {
        if (!fs.statSync(path.join(home, "member-records", "app-secrets")).isDirectory()) return false;
    } catch {
        return false;
    }
    return !fs.existsSync(path.join(home, "host-exec-grants", crewAppName(app)));
}

/** Installed configuration only. The next model call still has to prove the MCP is live. */
export function crewIntegrationStatus(app: CrewAppLocation) {
    try {
        const dir = crewAppDir(app);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'app.json'), 'utf8'));
        const installed = JSON.parse(fs.readFileSync(path.join(dir, 'installed.json'), 'utf8'));
        let config: { mcp_gateway?: { stub_servers?: string[]; stub_overrides?: Record<string, boolean> } } = {};
        try { config = JSON.parse(fs.readFileSync(path.join(dir, '../..', 'config.json'), 'utf8')); } catch { /* not configured */ }
        const name = `${crewAppName(app)}:michi`;
        const routed = config.mcp_gateway?.stub_overrides?.[name]
            ?? config.mcp_gateway?.stub_servers?.includes(name) ?? false;
        return { enabled: installed.enabled === true,
            installedVersion: typeof manifest.version === 'string' ? manifest.version : null,
            expectedVersion: CREW_APP_VERSION,
            updateRequired: crewAppNeedsSync(manifest.version),
            approvals: installed.enabled === true && installed.sessionApprovalConsentPending !== true && manifest.permissions?.sessionApproval === true,
            mcpDeclared: installed.enabled === true && !!manifest.mcpServers?.michi,
            mcpRouted: routed, steer: false as const,
            reconnectRequired: installed.enabled === true && crewReconnectRequired(app) };
    } catch { return { enabled: false, approvals: false, mcpDeclared: false, mcpRouted: false, steer: false as const,
        installedVersion: null, expectedVersion: CREW_APP_VERSION, updateRequired: false, reconnectRequired: false }; }
}

/**
 * The app's `installed.json` `enabled` flag (never the secret). A disabled
 * app can still exchange its secret, but the Gateway refuses its WS and treats
 * it as off, so Michi must not use it.
 */
function crewAppEnabled(app: CrewAppLocation): boolean {
    try {
        const installed = JSON.parse(fs.readFileSync(path.join(crewAppDir(app), "installed.json"), "utf8"));
        return installed?.enabled === true;
    } catch {
        return false;
    }
}

/**
 * Synchronous, offline readiness check: the adapter resolves, the App is
 * installed and enabled, and required MCP/approval configuration is present.
 * Never reads a secret or claims the MCP route is live; the adapter gets its
 * secret when it first signs in.
 */
export function crewAvailability(locations: CrewAdapterOptions): RuntimeAvailability {
    const resolved = resolveCrewAcpLaunchDetailed(locations);
    if (!resolved.launch) return { available: false, detail: resolved.detail };
    if (!isFile(path.join(crewAppDir(locations), "installed.json"))) {
        return {
            available: false,
            detail: `Install and enable the Kiro Crew app ${crewAppName(locations)} (not installed under ${path.dirname(crewAppDir(locations))})`,
        };
    }
    if (!crewAppEnabled(locations)) {
        return {
            available: false,
            detail: `Enable the Kiro Crew app ${crewAppName(locations)} in the Kiro Crew dashboard (Apps)`,
        };
    }
    const integration = crewIntegrationStatus(locations);
    if (integration.updateRequired) {
        return { available: false, detail: `Kiro Crew App update required (${integration.installedVersion ?? 'unknown'} → ${integration.expectedVersion}). Run michi update, then Sync michi-crew-runtime in Crew Apps. Existing custom or temporary sources must be refreshed with the compatibility helper first. Complete any launch approval or Gateway restart requested by Crew.` };
    }
    if (!integration.approvals) {
        return { available: false, detail: `Kiro Crew setup incomplete: install or Sync ${crewAppName(locations)} from your Michi crew-app directory, complete sessionApproval consent in Crew Apps, and confirm Enabled. Approvals must be handled in Michi.` };
    }
    if (!integration.mcpDeclared || !integration.mcpRouted) {
        return { available: false, detail: `Kiro Crew setup incomplete: install or Sync ${crewAppName(locations)} from your Michi crew-app directory, then enable and approve ${crewAppName(locations)}:michi Stub / Routed in Crew Developer > MCP Management and restart the Gateway.` };
    }
    return { available: true };
}
