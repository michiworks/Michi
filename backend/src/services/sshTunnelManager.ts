import { stalledDuring } from './performanceDiagnostics';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { BackendConnectionRecord } from './backendConnections';
import { log } from './logger';

// ProxyCommand transports (such as WSSH) can take over ten seconds to
// establish a cold connection after the desktop backend hands over to launchd.
export const SSH_CONNECT_TIMEOUT_SECONDS = 30;
const FORWARD_READY_TIMEOUT_MS = (SSH_CONNECT_TIMEOUT_SECONDS + 5) * 1000;

export type SshTunnelPhase = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface SshTunnelStatus {
  phase: SshTunnelPhase;
  error?: string;
}

type SpawnSsh = (binary: string, args: string[]) => ChildProcess;

interface TunnelState {
  configKey: string;
  localPort?: number;
  process?: ChildProcess;
  ready: Promise<string>;
  stderr: string;
  /** When proxied bytes last came back through this forward. */
  lastTrafficAt?: number;
}

// Proxied responses and SSE heartbeats (every 10 s) through a forward prove it
// carries bytes. A probe that times out on a slow but working path must not
// detach it and drop every in-flight stream with it.
const TRAFFIC_LIVENESS_MS = 10_000;

interface TunnelIntent {
  connection: BackendConnectionRecord;
  attempts: number;
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  probe?: AbortController;
}

interface SshTunnelManagerDeps {
  spawnSsh?: SpawnSsh;
  allocatePort?: () => Promise<number>;
  waitUntilReady?: (port: number, process: ChildProcess) => Promise<void>;
  sshBinary?: string;
  probeTransport?: (apiUrl: string, signal: AbortSignal) => Promise<boolean>;
  probeIntervalMs?: number;
  probeFailureThreshold?: number;
  maxRecoveryAttempts?: number;
  recoveryDelayMs?: number;
  /** Supervision events; they name the connection id only, never its host, user or token. */
  logger?: Pick<typeof log, 'info' | 'warn'>;
}

function connectionConfigKey(connection: BackendConnectionRecord): string {
  return [
    connection.sshUser ?? '',
    connection.sshHost ?? '',
    connection.sshPort ?? 22,
    connection.remotePort ?? 3000,
  ].join('\0');
}

export function buildSshTunnelArgs(connection: BackendConnectionRecord, localPort: number): string[] {
  if (connection.transport !== 'ssh' || !connection.sshHost) {
    throw new Error('SSH connection configuration is incomplete');
  }
  const target = connection.sshUser
    ? `${connection.sshUser}@${connection.sshHost}`
    : connection.sshHost;
  const args = [
    '-N',
    '-T',
    '-C',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-o', `ConnectTimeout=${SSH_CONNECT_TIMEOUT_SECONDS}`,
    '-o', 'StrictHostKeyChecking=yes',
    // The supervised child must own its forward, even when ssh_config enables
    // multiplexing. Continue inheriting routing, ProxyCommand and identities.
    '-o', 'ControlPath=none',
    '-o', 'ControlMaster=no',
    '-L', `127.0.0.1:${localPort}:127.0.0.1:${connection.remotePort ?? 3000}`,
  ];
  if (connection.sshPort) args.push('-p', String(connection.sshPort));
  args.push(target);
  return args;
}

async function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate a local SSH port')));
        return;
      }
      const port = address.port;
      server.close((err) => err ? reject(err) : resolve(port));
    });
  });
}

async function waitForLoopbackPort(port: number, process: ChildProcess): Promise<void> {
  const deadline = Date.now() + FORWARD_READY_TIMEOUT_MS;
  for (;;) {
    if (process.exitCode !== null || process.signalCode || process.killed) throw new Error(`SSH exited (${process.exitCode ?? process.signalCode ?? 'stopped'})`);
    const connected = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      const done = (ok: boolean) => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(250);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });
    if (connected) return;
    if (Date.now() >= deadline) throw new Error('Timed out waiting for SSH port forwarding');
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
}

function defaultSpawn(binary: string, args: string[]): ChildProcess {
  return spawn(binary, args, {
    env: process.env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

async function probeTransport(apiUrl: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(`${apiUrl}/health`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]), redirect: 'manual',
    });
    // Even an auth/service error proves that the forward carries bytes. The
    // caller still has to verify Michi identity, credentials and readiness.
    await response.body?.cancel();
    return true;
  } catch { return false; }
}

export class SshTunnelManager {
  private readonly states = new Map<string, TunnelState>();
  private readonly statuses = new Map<string, SshTunnelStatus>();
  private readonly spawnSsh: SpawnSsh;
  private readonly allocatePort: () => Promise<number>;
  private readonly waitUntilReady: (port: number, process: ChildProcess) => Promise<void>;
  private readonly sshBinary: string;
  private readonly intents = new Map<string, TunnelIntent>();
  private readonly probeTransport: NonNullable<SshTunnelManagerDeps['probeTransport']>;
  private readonly probeIntervalMs: number;
  private readonly probeFailureThreshold: number;
  private readonly maxRecoveryAttempts: number;
  private readonly recoveryDelayMs: number;
  private readonly log: NonNullable<SshTunnelManagerDeps['logger']>;
  private readonly connectedListeners = new Set<(connectionId: string) => void>();

  constructor(deps: SshTunnelManagerDeps = {}) {
    this.spawnSsh = deps.spawnSsh ?? defaultSpawn;
    this.allocatePort = deps.allocatePort ?? allocateLoopbackPort;
    this.waitUntilReady = deps.waitUntilReady ?? waitForLoopbackPort;
    this.sshBinary = deps.sshBinary ?? (process.env.MICHI_SSH_BIN?.trim() || 'ssh');
    this.probeTransport = deps.probeTransport ?? probeTransport;
    this.probeIntervalMs = deps.probeIntervalMs ?? 15_000;
    this.probeFailureThreshold = deps.probeFailureThreshold ?? 3;
    this.maxRecoveryAttempts = deps.maxRecoveryAttempts ?? 6;
    this.recoveryDelayMs = deps.recoveryDelayMs ?? 1_000;
    this.log = deps.logger ?? log;
  }

  isSupervising(connectionId: string): boolean {
    const intent = this.intents.get(connectionId);
    return !!intent && (!!intent.timer || this.status(connectionId).phase === 'connecting'
      || this.status(connectionId).phase === 'connected' || intent.attempts < this.maxRecoveryAttempts);
  }

  /** Bytes from the remote arrived through this forward: a proxied response or a stream chunk. */
  noteTraffic(connectionId: string, apiUrl: string): void {
    const state = this.states.get(connectionId);
    if (state?.localPort && apiUrl === `http://127.0.0.1:${state.localPort}/api`) state.lastTrafficAt = Date.now();
  }

  /**
   * Fresh evidence that SSH to this machine works again (a remote inspection
   * just succeeded through the same route): skip a pending backoff wait and a
   * spent retry budget, so the next apiUrl() reconnects now instead of
   * refusing. A connecting or connected tunnel is left alone.
   */
  clearBackoff(connectionId: string): void {
    const intent = this.intents.get(connectionId);
    const phase = this.status(connectionId).phase;
    if (!intent || phase === 'connecting' || phase === 'connected') return;
    clearTimeout(intent.timer);
    intent.timer = undefined;
    intent.attempts = 0;
    intent.failures = 0;
  }

  /** One early, coalesced health check after a failed request or host wake. */
  checkNow(connectionId?: string): void {
    for (const [id, intent] of this.intents) {
      if (connectionId && connectionId !== id) continue;
      if (this.status(id).phase === 'connected') void this.check(id, intent);
    }
  }

  private schedule(id: string, intent: TunnelIntent, delay: number, run: () => void): void {
    clearTimeout(intent.timer);
    intent.timer = setTimeout(() => {
      intent.timer = undefined;
      if (this.intents.get(id) === intent) run();
    }, delay);
    intent.timer.unref?.();
  }

  private async check(id: string, intent: TunnelIntent): Promise<void> {
    const state = this.states.get(id);
    if (intent.probe || !state?.localPort || this.status(id).phase !== 'connected') return;
    const controller = new AbortController();
    intent.probe = controller;
    const startedAt = Date.now();
    let alive = false;
    try { alive = await this.probeTransport(`http://127.0.0.1:${state.localPort}/api`, controller.signal); }
    catch { /* probes cannot escape the supervisor */ }
    finally { if (intent.probe === controller) intent.probe = undefined; }
    if (controller.signal.aborted || this.intents.get(id) !== intent || this.states.get(id) !== state) return;
    if (!alive && Date.now() - (state.lastTrafficAt ?? -Infinity) < TRAFFIC_LIVENESS_MS) alive = true;
    if (alive) {
      if (intent.failures > 0) this.log.info('tunnel', 'forward responding again', { connectionId: id, failures: intent.failures });
      intent.failures = 0;
      intent.attempts = 0; // A local bind alone never resets the retry budget.
    } else if (stalledDuring(startedAt)) {
      this.log.info('tunnel', 'deferring forward probe after a local stall', { connectionId: id });
    } else if (++intent.failures >= this.probeFailureThreshold) {
      this.log.warn('tunnel', 'forward stopped responding; detaching', { connectionId: id, failures: intent.failures });
      this.detach(id);
      this.statuses.set(id, { phase: 'error', error: 'SSH forwarding stopped responding' });
      this.retry(id, intent);
      return;
    } else {
      this.log.warn('tunnel', 'forward probe failed', { connectionId: id, failures: intent.failures, threshold: this.probeFailureThreshold });
    }
    this.schedule(id, intent, alive ? this.probeIntervalMs : Math.min(2_000, this.probeIntervalMs), () => { void this.check(id, intent); });
  }

  private retry(id: string, intent: TunnelIntent): void {
    if (this.intents.get(id) !== intent || intent.timer) return;
    if (intent.attempts >= this.maxRecoveryAttempts) {
      this.log.warn('tunnel', 'reconnect attempts exhausted', { connectionId: id, attempts: intent.attempts });
      return;
    }
    const delay = Math.min(30_000, this.recoveryDelayMs * 2 ** intent.attempts++);
    this.log.info('tunnel', 'reconnect scheduled', { connectionId: id, attempt: intent.attempts, delayMs: delay });
    this.schedule(id, intent, delay, () => {
      intent.failures = 0;
      void this.open(intent.connection, intent).catch(() => {});
    });
  }

  status(connectionId: string): SshTunnelStatus {
    return this.statuses.get(connectionId) ?? { phase: 'disconnected' };
  }

  /**
   * The API URL of this connection's tunnel while it is connected to the
   * connection's current target; null otherwise. Unlike apiUrl() it never
   * starts, restarts or waits for one (settings sync rides only an open tunnel).
   */
  connectedApiUrl(connection: BackendConnectionRecord): string | null {
    const state = this.states.get(connection.id);
    if (this.status(connection.id).phase !== 'connected' || !state?.localPort
      || state.configKey !== connectionConfigKey(connection)
      || (state.process && state.process.exitCode !== null)) return null;
    return `http://127.0.0.1:${state.localPort}/api`;
  }

  /** Called each time a tunnel finishes connecting, first or again; returns the unsubscribe. */
  onConnected(listener: (connectionId: string) => void): () => void {
    this.connectedListeners.add(listener);
    return () => { this.connectedListeners.delete(listener); };
  }

  async apiUrl(connection: BackendConnectionRecord, onDiagnostic?: (source: string, message: string) => void): Promise<string> {
    if (connection.transport === 'direct') return connection.apiUrl;
    const configKey = connectionConfigKey(connection);
    let intent = this.intents.get(connection.id);
    if (intent && connectionConfigKey(intent.connection) !== configKey) this.stop(connection.id);
    intent = this.intents.get(connection.id);
    if (!intent) {
      intent = { connection: { ...connection }, attempts: 0, failures: 0 };
      this.intents.set(connection.id, intent);
    }
    const existing = this.states.get(connection.id);
    if (
      existing?.configKey === configKey
      && (!existing.process || existing.process.exitCode === null)
    ) {
      return existing.ready;
    }
    if (intent.timer && this.status(connection.id).phase === 'error') {
      throw new Error(this.status(connection.id).error ?? 'SSH reconnecting');
    }
    if (intent.attempts >= this.maxRecoveryAttempts) throw new Error(this.status(connection.id).error ?? 'SSH recovery exhausted');
    if (existing) this.detach(connection.id);
    return this.open(connection, intent, onDiagnostic);
  }

  private async open(connection: BackendConnectionRecord, intent: TunnelIntent,
    onDiagnostic?: (source: string, message: string) => void): Promise<string> {
    if (this.intents.get(connection.id) !== intent) throw new Error('SSH tunnel was stopped');
    clearTimeout(intent.timer);
    intent.timer = undefined;

    this.statuses.set(connection.id, { phase: 'connecting' });
    const state: TunnelState = {
      configKey: connectionConfigKey(connection),
      ready: Promise.resolve(''),
      stderr: '',
    };
    this.states.set(connection.id, state);

    state.ready = (async () => {
      try {
        const localPort = await this.allocatePort();
        if (this.states.get(connection.id) !== state) {
          throw new Error('SSH tunnel was stopped');
        }
        state.localPort = localPort;
        const args = buildSshTunnelArgs(connection, localPort);
        onDiagnostic?.('tunnel command', this.sshBinary + ' ' + args.join(' '));
        const child = this.spawnSsh(this.sshBinary, args);
        let diagnosticStderr = '';
        if (onDiagnostic) child.stderr?.on('data', chunk => { diagnosticStderr = (diagnosticStderr + String(chunk)).slice(-2_000_000); });
        const recordDiagnostic = () => onDiagnostic?.('tunnel stderr (last 2 MB)', diagnosticStderr || '[empty]');
        if (onDiagnostic) child.once('error', error => onDiagnostic('tunnel spawn', error.stack ?? error.message));
        if (onDiagnostic) child.once('close', (code, signal) => { recordDiagnostic(); onDiagnostic('tunnel exit', 'code=' + code + ' signal=' + signal); });
        state.process = child;
        child.stderr?.on('data', (chunk) => {
          state.stderr = `${state.stderr}${String(chunk)}`.slice(-4_000);
        });
        child.once('exit', (code, signal) => {
          if (this.states.get(connection.id) !== state) return;
          this.log.warn('tunnel', 'ssh exited', { connectionId: connection.id, code, signal });
          this.detach(connection.id);
          const detail = state.stderr.trim() || `SSH exited (${code ?? signal ?? 'unknown'})`;
          this.statuses.set(connection.id, { phase: 'error', error: detail });
          this.retry(connection.id, intent);
        });
        const childFailure = new Promise<never>((_resolve, reject) => {
          child.once('error', (err) => reject(err));
          child.once('exit', (code, signal) => {
            reject(new Error(`SSH exited (${code ?? signal ?? 'unknown'})`));
          });
        });
        try { await Promise.race([this.waitUntilReady(localPort, child), childFailure]); }
        finally { recordDiagnostic(); }
        if (this.states.get(connection.id) !== state) {
          throw new Error('SSH tunnel was stopped');
        }
        this.statuses.set(connection.id, { phase: 'connected' });
        // attempt > 0 until the first healthy probe: a reconnect after a drop.
        this.log.info('tunnel', intent.attempts > 0 ? 'reconnected' : 'connected', { connectionId: connection.id, attempt: intent.attempts });
        this.schedule(connection.id, intent, this.probeIntervalMs, () => { void this.check(connection.id, intent); });
        // After this attempt's own callers: a listener sees the tunnel as connected.
        queueMicrotask(() => {
          if (this.states.get(connection.id) !== state) return;
          for (const listener of this.connectedListeners) {
            try { listener(connection.id); } catch { /* a listener cannot break the supervisor */ }
          }
        });
        return `http://127.0.0.1:${localPort}/api`;
      } catch (err) {
        const detail = state.stderr.trim();
        if (this.states.get(connection.id) === state) {
          // The error text can name the host; the id is enough to correlate.
          this.log.warn('tunnel', 'connect failed', { connectionId: connection.id, attempt: intent.attempts });
          this.states.delete(connection.id);
          this.statuses.set(connection.id, {
            phase: 'error',
            error: detail || (err as Error).message,
          });
          this.retry(connection.id, intent);
        }
        if (state.process?.exitCode === null) state.process.kill('SIGTERM');
        throw new Error(detail || (err as Error).message);
      }
    })();
    return state.ready;
  }

  stop(connectionId: string, expectedApiUrl?: string): void {
    const state = this.states.get(connectionId);
    // A failed probe belongs to one tunnel. A concurrent reconnect may have
    // already replaced it while that probe was in flight.
    if (expectedApiUrl && (!state?.localPort || expectedApiUrl !== `http://127.0.0.1:${state.localPort}/api`)) return;
    const intent = this.intents.get(connectionId);
    this.intents.delete(connectionId);
    clearTimeout(intent?.timer);
    intent?.probe?.abort();
    this.detach(connectionId);
    this.statuses.set(connectionId, { phase: 'disconnected' });
  }

  private detach(connectionId: string): void {
    const state = this.states.get(connectionId);
    this.states.delete(connectionId);
    const intent = this.intents.get(connectionId);
    clearTimeout(intent?.timer);
    if (intent) { intent.timer = undefined; intent.probe?.abort(); intent.probe = undefined; }
    if (state?.process?.exitCode === null) state.process.kill('SIGTERM');
  }

  shutdown(): void {
    for (const id of Array.from(this.intents.keys())) this.stop(id);
  }
}

export const sshTunnelManager = new SshTunnelManager();
