import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { agentSpawnEnv } from '../agents/agentSpawnEnv';

/** What `aws sts get-caller-identity` answers. */
export interface AwsIdentity { Account?: unknown; Arn?: unknown }

const runAws = promisify(execFile);
async function callerIdentity(name: string): Promise<AwsIdentity> {
  const { stdout } = await runAws('aws', ['sts', 'get-caller-identity', '--profile', name, '--output', 'json'], {
    env: agentSpawnEnv(), timeout: 8000, maxBuffer: 16384, windowsHide: true,
  });
  return JSON.parse(stdout) as AwsIdentity;
}

const ASSUMED_ROLE = /^arn:aws(?:-[a-z0-9-]+)?:sts::(\d{12}):assumed-role\/([\w+=,.@-]{1,64})\/[\w+=,.@-]{2,64}$/;

/** An assumed role of its own account whose name says ReadOnly. */
export function readOnlyIdentity({ Account, Arn }: AwsIdentity): boolean {
  const match = typeof Arn === 'string' ? ASSUMED_ROLE.exec(Arn) : null;
  return !!match && Account === match[1] && /readonly/i.test(match[2]);
}

function validName(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,127}$/.test(name);
}

function profileNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split('\n')) {
    const section = /^\[(?:profile\s+([^\]]+)|(default))\]$/.exec(line.trim());
    const name = section?.[1] ?? section?.[2];
    if (name && validName(name)) names.add(name);
  }
  return names;
}

/** How long a check that could not run (expired credentials, no network) stands. */
const RETRY_MS = 60_000;

/**
 * Whether a Run may read AWS with a profile: the profiles of ~/.aws/config
 * that its parent chat's agent uses on this machine, those whose identity is
 * an assumed role named ReadOnly. Nothing is set up: STS checks a profile the
 * first time a Run reads with it, and the answer stands until ~/.aws/config
 * changes; a check that could not run is tried again after a minute. A
 * hosted tenant does not own the machine's AWS config: none.
 */
export function createRunAwsProfileCheck({
  awsConfig = path.join(os.homedir(), '.aws', 'config'),
  lookup = callerIdentity,
  now = Date.now,
  hosted = () => process.env.MICHI_CLOUD === '1',
}: { awsConfig?: string; lookup?: (name: string) => Promise<AwsIdentity>; now?: () => number; hosted?: () => boolean } = {}) {
  let config: { signature: string; names: Promise<Set<string>> } | null = null;
  const answers = new Map<string, { readOnly: Promise<boolean>; until: number }>();
  return async (name: string): Promise<boolean> => {
    if (hosted() || !validName(name)) return false;
    const info = await stat(awsConfig).catch(() => null);
    const signature = info ? `${info.ino}:${info.mtimeMs}:${info.size}` : '';
    if (config?.signature !== signature) {
      config = { signature, names: info ? readFile(awsConfig, 'utf8').then(profileNames, () => new Set()) : Promise.resolve(new Set()) };
      answers.clear();
    }
    if (!(await config.names).has(name)) return false;
    const known = answers.get(name);
    if (known && now() < known.until) return known.readOnly;
    const entry = { readOnly: Promise.resolve(false), until: Infinity };
    entry.readOnly = lookup(name).then(readOnlyIdentity, () => {
      entry.until = now() + RETRY_MS;
      return false;
    });
    answers.set(name, entry);
    return entry.readOnly;
  };
}

export const isRunAwsReadOnlyProfile = createRunAwsProfileCheck();
