/**
 * What Michi asks Kiro Crew as the Gateway's local owner (Kiro Crew 0.13+).
 *
 * 0.13 keeps app secrets in a sealed store and refuses the `.app_secret` file
 * older versions left in the app's folder. A self-managed app gets its secret
 * only in the answer to an owner-authenticated `POST /api/apps/register`, and
 * the token exchange also needs the marker an owner's enable records, which
 * only `POST /api/apps/<app>/enable` writes. A process on the Gateway's host
 * proves it is the owner the way Kiro Crew's CLI and desktop app do: the
 * Gateway's local secret buys a short-lived link token from `/api/token/local`.
 *
 * Nothing here writes a secret to disk: Crew's sandboxed agents can read most
 * of the home directory, and this App can answer approvals.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeErrorMessage } from './acp/crewFrames';
import { CrewGatewayError } from './acp/gatewayTypes';
import { crewAppName, crewHomeDir, type CrewAppLocation } from './crewLaunch';

/** Error code of a token exchange the owner has to allow again (see {@link reconnectCrewApp}). */
export const CREW_RECONNECT_REQUIRED = 'crew_app_reconnect_required';

const DEFAULT_TIMEOUT_MS = 30_000;
/** As long as Kiro Crew's own CLI asks for. */
const OWNER_TOKEN_TTL = '2m';
/** The binds that cover each loopback family (kiro_crew.instances.run_marker). */
const FAMILY_BINDS = { v4: ['127.0.0.1', '0.0.0.0'], v6: ['::1', '::'] } as const;
type Family = keyof typeof FAMILY_BINDS;

export interface CrewOwnerTarget extends CrewAppLocation {
    /** Loopback Gateway URL, e.g. http://127.0.0.1:5476. */
    baseUrl: string;
    timeoutMs?: number;
}

function ownerError(message: string, status?: number, code?: string): CrewGatewayError {
    return new CrewGatewayError(sanitizeErrorMessage(message), status, code);
}

function dialFamilies(hostname: string): Family[] | null {
    const host = hostname.replace(/^\[(.*)\]$/, '$1');
    if (host === 'localhost' || host === 'kirocrew.localhost') return ['v4', 'v6'];
    if (host === '127.0.0.1') return ['v4'];
    if (host === '::1') return ['v6'];
    return null;
}

function readTrimmed(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8').trim();
    } catch {
        return '';
    }
}

/**
 * The Gateway's local secret for the listener `baseUrl` reaches, or '' to
 * refuse. Kiro Crew's read_local_secret with a dial host: every family the host
 * reaches must carry the same secret; a Gateway that published listener entries
 * but none covering this dial refuses; only one that published none falls back
 * to the per-port file, then `.local_secret`.
 */
export function localOwnerSecret(home: string, baseUrl: string): string {
    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        return '';
    }
    const families = dialFamilies(url.hostname);
    if (!families) return '';
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    const run = path.join(home, 'run');
    const perFamily = families.map((family) => new Set(FAMILY_BINDS[family]
        .map((bind) => readTrimmed(path.join(run, `gateway-${port}-${bind.replace(/:/g, '_')}.secret`)))
        .filter(Boolean)));
    const shared = [...perFamily[0]].filter((secret) => perFamily.every((set) => set.has(secret))).sort();
    if (shared.length) return shared[0];
    let entries: string[];
    try {
        entries = fs.readdirSync(run);
    } catch (error) {
        // A run/ that cannot be listed might hold the entry that forbids the fallback.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return '';
        entries = [];
    }
    if (entries.some((name) => name.startsWith(`gateway-${port}-`) && name.endsWith('.secret'))) return '';
    return readTrimmed(path.join(run, `gateway-${port}.secret`)) || readTrimmed(path.join(home, '.local_secret'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readJson(file: string): Record<string, unknown> | null {
    try {
        const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
        return isRecord(value) ? value : null;
    } catch {
        return null;
    }
}

/** The App as Kiro Crew installed it, or null when it is not installed. */
function installedApp(target: CrewAppLocation): { installed: Record<string, unknown>; manifest: Record<string, unknown> } | null {
    const dir = path.join(crewHomeDir(target), 'apps', crewAppName(target));
    const installed = readJson(path.join(dir, 'installed.json'));
    const manifest = readJson(path.join(dir, 'app.json'));
    return installed && manifest ? { installed, manifest } : null;
}

function notInstalled(target: CrewAppLocation): CrewGatewayError {
    return ownerError(`Crew app "${crewAppName(target)}" is not installed under ${path.join(crewHomeDir(target), 'apps')}. `
        + 'Install and enable the app in Kiro Crew first.');
}

/** One request to the Gateway. A route's query (which can carry the owner token) never reaches an error. */
async function call(target: CrewOwnerTarget, method: string, route: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
    const timeoutMs = target.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const where = `${method} ${route.split('?')[0]}`;
    let res: Response;
    try {
        res = await fetch(`${new URL(target.baseUrl).origin}${route}`, {
            method,
            headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (error) {
        const timedOut = isRecord(error) && error.name === 'TimeoutError';
        throw ownerError(timedOut ? `Kiro Crew did not answer ${where} within ${timeoutMs} ms`
            : `Kiro Crew request failed: ${where}; is the Gateway running?`);
    }
    const answer = await res.text().catch(() => '');
    let parsed: unknown;
    try {
        parsed = JSON.parse(answer);
    } catch {
        parsed = undefined;
    }
    if (!res.ok) {
        const message = isRecord(parsed) ? text(parsed.error) : undefined;
        throw ownerError(`Kiro Crew refused ${where} (HTTP ${res.status})${message ? `: ${message}` : ''}`,
            res.status, isRecord(parsed) ? text(parsed.code) : undefined);
    }
    return parsed;
}

async function ownerToken(target: CrewOwnerTarget): Promise<string> {
    const home = crewHomeDir(target);
    const secret = localOwnerSecret(home, target.baseUrl);
    if (!secret) {
        throw ownerError(`Kiro Crew's local owner secret for ${new URL(target.baseUrl).host} is not readable under ${home}; `
            + 'Michi must run on the same machine as the Gateway.');
    }
    const answer = await call(target, 'GET', `/api/token/local?ttl=${OWNER_TOKEN_TTL}`, { 'X-Local-Secret': secret });
    const token = isRecord(answer) ? text(answer.token) : undefined;
    if (!token) throw ownerError('Kiro Crew returned no owner token');
    return token;
}

/**
 * The installed App's secret, from an owner registration (Kiro Crew returns the
 * sealed one, or issues one for an App an older version installed). Never
 * registers an App Kiro Crew does not have: a first registration installs and
 * enables it, which is the owner's decision in Crew. No manifest is sent, so
 * the App's permissions and their consent stay as the owner left them; only
 * the install record's origin becomes "external", and Sync keeps working.
 */
export async function registerCrewApp(target: CrewOwnerTarget): Promise<string> {
    const app = installedApp(target);
    if (!app) throw notInstalled(target);
    const name = crewAppName(target);
    const version = text(app.manifest.version) ?? text(app.installed.version);
    if (!version) throw ownerError(`Crew app "${name}" has no version in its install record`);
    const source = text(app.installed.source);
    const token = await ownerToken(target);
    const answer = await call(target, 'POST', `/api/apps/register?token=${encodeURIComponent(token)}`, {}, {
        name,
        version,
        displayName: text(app.manifest.displayName) ?? text(app.installed.displayName) ?? name,
        ...(source ? { source } : {}),
        resources: text(app.installed.resources) ?? 'gateway',
        lifecycle: text(app.installed.lifecycle) ?? 'gateway',
    });
    const secret = isRecord(answer) ? text(answer.secret) : undefined;
    if (!secret) throw ownerError(`Kiro Crew registered "${name}" but returned no app secret`);
    return secret;
}

/**
 * Records the owner's enable of the installed App again, which Kiro Crew 0.13
 * requires before the App may mint tokens. Only for the owner's own request:
 * an enable also ends an owner's disable in Crew.
 */
export async function reconnectCrewApp(target: CrewOwnerTarget): Promise<void> {
    if (!installedApp(target)) throw notInstalled(target);
    const token = await ownerToken(target);
    await call(target, 'POST', `/api/apps/${encodeURIComponent(crewAppName(target))}/enable?token=${encodeURIComponent(token)}`, {}, {});
}
