import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { localOwnerSecret, reconnectCrewApp, registerCrewApp } from '../src/adapters/crew/crewOwner';
import { CrewGatewayError } from '../src/adapters/crew/acp/gatewayTypes';
import { crewIntegrationStatus } from '../src/adapters/crew/crewLaunch';

const APP = 'michi-crew-runtime';
const OWNER_TOKEN = 'owner.link-token';

function tempHome(t: TestContext): string {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-owner-test-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return home;
}

function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o600 });
}

function install(home: string, installed: object = {}): void {
    write(path.join(home, 'apps', APP, 'installed.json'), JSON.stringify({ enabled: true, source: '/opt/michi/crew-app',
        origin: 'local', resources: 'gateway', lifecycle: 'gateway', version: '0.6.0', ...installed }));
    write(path.join(home, 'apps', APP, 'app.json'), JSON.stringify({ name: APP, version: '0.6.1', displayName: 'Michi Crew Runtime',
        permissions: { sessionApproval: true } }));
}

test('the local owner secret follows the listener the URL reaches, as Kiro Crew does', (t) => {
    const home = tempHome(t);
    const run = path.join(home, 'run');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5476'), '', 'nothing published');
    write(path.join(home, '.local_secret'), 'shared\n');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5476'), 'shared', 'an old Gateway: the home-wide file');
    write(path.join(run, 'gateway-5476.secret'), 'per-port');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5476'), 'per-port');
    write(path.join(run, 'gateway-5476-__1.secret'), 'v6');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5476'), '', 'listener entries that miss this family refuse');
    assert.equal(localOwnerSecret(home, 'http://[::1]:5476'), 'v6');
    write(path.join(run, 'gateway-5476-127.0.0.1.secret'), 'v4');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5476'), 'v4');
    assert.equal(localOwnerSecret(home, 'http://localhost:5476'), '', 'localhost reaches both families, which hold different secrets');
    write(path.join(run, 'gateway-5476-127.0.0.1.secret'), 'v6');
    assert.equal(localOwnerSecret(home, 'http://localhost:5476'), 'v6');
    assert.equal(localOwnerSecret(home, 'http://127.0.0.1:5999'), 'shared', 'another port has no entries of its own');
    for (const url of ['http://10.0.0.5:5476', 'http://gateway.example.com:5476', 'not a url']) {
        assert.equal(localOwnerSecret(home, url), '', url);
    }
});

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }

async function gateway(t: TestContext, answer: (req: Seen, res: http.ServerResponse) => void) {
    const seen: Seen[] = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
            const entry = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
            seen.push(entry);
            answer(entry, res);
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
    const port = (server.address() as AddressInfo).port;
    return { port, baseUrl: `http://127.0.0.1:${port}`, seen };
}

function reply(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

/** Kiro Crew's owner routes: the local token, registration and enable. */
function ownerRoutes(port: () => number, overrides: Partial<Record<'register' | 'enable', [number, unknown]>> = {}) {
    return (req: Seen, res: http.ServerResponse) => {
        if (req.url === '/api/token/local?ttl=2m') {
            return req.headers['x-local-secret'] === `local-${port()}` ? reply(res, 200, { token: OWNER_TOKEN, expires_in: 120 })
                : reply(res, 403, { error: 'invalid secret', code: 'invalid_secret' });
        }
        const owner = new URL(req.url, 'http://x').searchParams.get('token') === OWNER_TOKEN;
        if (req.url.startsWith('/api/apps/register?')) {
            if (!owner) return reply(res, 403, { error: 'owner only', code: 'owner_only' });
            const [status, body] = overrides.register ?? [201, { ok: true, secret: 'sealed-secret' }];
            return reply(res, status, body);
        }
        if (req.url.startsWith(`/api/apps/${APP}/enable?`)) {
            if (!owner) return reply(res, 403, { error: 'owner only', code: 'owner_only' });
            const [status, body] = overrides.enable ?? [200, { ok: true, message: `${APP} is already enabled` }];
            return reply(res, status, body);
        }
        reply(res, 404, { error: 'unexpected' });
    };
}

test('registration returns the sealed secret for the installed App and keeps its permissions as they are', async (t) => {
    let port = 0;
    const gw = await gateway(t, ownerRoutes(() => port));
    port = gw.port;
    const home = tempHome(t);
    install(home);
    write(path.join(home, 'run', `gateway-${port}-127.0.0.1.secret`), `local-${port}`);

    assert.equal(await registerCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), 'sealed-secret');

    assert.deepEqual(gw.seen.map((r) => `${r.method} ${r.url.split('?')[0]}`), ['GET /api/token/local', 'POST /api/apps/register']);
    assert.deepEqual(JSON.parse(gw.seen[1].body), { name: APP, version: '0.6.1', displayName: 'Michi Crew Runtime',
        source: '/opt/michi/crew-app', resources: 'gateway', lifecycle: 'gateway' }, 'no manifest, so no consent changes');
    assert.equal(fs.existsSync(path.join(home, 'apps', APP, '.app_secret')), false, 'nothing is written');
});

test('an App Kiro Crew does not have is never registered, since that would install and enable it', async (t) => {
    const gw = await gateway(t, (_req, res) => reply(res, 500, {}));
    const home = tempHome(t);
    write(path.join(home, 'run', `gateway-${gw.port}-127.0.0.1.secret`), 'local');
    await assert.rejects(registerCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), /not installed/);
    await assert.rejects(reconnectCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), /not installed/);
    assert.equal(gw.seen.length, 0);
});

test('refusals name the step and status, never the owner token', async (t) => {
    let port = 0;
    const gw = await gateway(t, ownerRoutes(() => port, { register: [400, { error: 'blocked by admission policy' }],
        enable: [409, { error: 'asks to control your chats', code: 'session_approval_consent_required' }] }));
    port = gw.port;
    const home = tempHome(t);
    install(home);
    await assert.rejects(registerCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), /local owner secret .* same machine/,
        'no local secret: nothing is sent');
    assert.equal(gw.seen.length, 0);

    write(path.join(home, 'run', `gateway-${port}-127.0.0.1.secret`), `local-${port}`);
    await assert.rejects(registerCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), (error: unknown) => {
        assert.ok(error instanceof CrewGatewayError);
        assert.match(error.message, /POST \/api\/apps\/register \(HTTP 400\): blocked by admission policy/);
        assert.doesNotMatch(error.message, new RegExp(OWNER_TOKEN));
        return true;
    });
    await assert.rejects(reconnectCrewApp({ baseUrl: gw.baseUrl, kirocrewHome: home }), (error: unknown) => {
        assert.ok(error instanceof CrewGatewayError);
        assert.equal(error.code, 'session_approval_consent_required');
        assert.doesNotMatch(error.message, new RegExp(OWNER_TOKEN));
        return true;
    });
    assert.equal(gw.seen.at(-1)?.url.split('?')[0], `/api/apps/${APP}/enable`);
});

test('status asks to reconnect only where the Gateway seals app secrets and holds no owner enable for the App', (t) => {
    const home = tempHome(t);
    install(home);
    const status = () => crewIntegrationStatus({ kirocrewHome: home }).reconnectRequired;
    assert.equal(status(), false, 'Kiro Crew 0.12 keeps no sealed secrets');
    fs.mkdirSync(path.join(home, 'member-records', 'app-secrets'), { recursive: true });
    assert.equal(status(), true);
    write(path.join(home, 'host-exec-grants', APP), '');
    assert.equal(status(), false);
    fs.rmSync(path.join(home, 'host-exec-grants', APP));
    install(home, { enabled: false });
    assert.equal(status(), false, 'a disabled App is enabled in Crew, not reconnected');
    assert.equal(crewIntegrationStatus({ kirocrewHome: tempHome(t) }).reconnectRequired, false, 'not installed');
});
