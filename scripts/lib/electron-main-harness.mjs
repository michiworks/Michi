// Loads the built Electron main process (electron/dist, `npm run
// electron:build-main`) in plain Node with an in-memory Electron, node-pty and
// child_process.fork, so scripts/electron-main-lifecycle.test.mjs and
// scripts/electron-tray.test.mjs can drive its lifecycle without a display, a
// real backend, launchd, PTYs or user files. Every module under electron/dist
// gets the doubles, so the tests keep working when main.ts is split into modules.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const realChildProcess = require('node:child_process');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const distDir = path.join(root, 'electron', 'dist');
const mainEntry = path.join(root, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).main);

let active = null;
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  const fromMain = typeof parent?.filename === 'string' && parent.filename.startsWith(distDir + path.sep);
  if (active && fromMain && Object.hasOwn(active.modules, request)) return active.modules[request];
  return originalLoad.call(this, request, parent, isMain);
};

// main.ts's log lines, console notices and startup marks; the tests read the log file instead.
const ELOG_LINE = /^(\d{4}-\d{2}-\d{2}T\S+ (INFO |WARN |ERROR) |\[(devtools|main)\] |\{"type":"startup")/;
const SANDBOXED_ENV = /^(MICHI_|ELECTRON_|CLAUDE|ANTHROPIC|KIRO_)|^PORT$/;

function event() {
  return { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
}

/** Polls until `predicate` returns a truthy value; fails after `timeoutMs`. */
export async function waitFor(predicate, message = 'condition', timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createBackend() {
  const requests = [];
  const streams = new Set();
  const servers = new Map();
  let healthy = true;
  let companionTray = null;
  /** Whether the desktop notifier wins the claims it makes. */
  const claims = { won: true };
  const handler = (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy', service: 'michi-backend' }));
    } else if (req.method === 'GET' && req.url === '/api/companion/tray' && companionTray) {
      // The tray's data (setCompanionTray); a backend that is not healthy does not give it.
      res.writeHead(healthy ? 200 : 503, { 'content-type': 'application/json' });
      res.end(healthy ? JSON.stringify(companionTray) : '{}');
    } else if (req.method === 'GET' && req.url === '/api/attention/desktop/stream') {
      // Electron main's one subscription (attentionNotifications.ts).
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      streams.add(res);
      res.on('close', () => streams.delete(res));
    } else if (req.method === 'POST' && /^\/api\/attention\/desktop\/notifications\/[^/]+\/claim$/.test(req.url)) {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ claimed: claims.won, claimedByWindowId: claims.won ? 'desktop-notifier' : 'a-window', status: 'active' }));
    } else {
      req.resume();
      res.writeHead(req.method === 'POST' ? 200 : 404);
      res.end('{}');
    }
  };
  return {
    requests,
    streams,
    setHealthy(value) { healthy = value; },
    /** What GET /api/companion/tray answers (a CompanionTrayDto); null, the default: 404, as a backend without it. */
    setCompanionTray(body) { companionTray = body; },
    /** Starts answering on `port` (0 picks one) unless it already does; resolves the port. */
    async listen(port = 0) {
      if (servers.has(port)) return port;
      const server = http.createServer(handler);
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      const bound = server.address().port;
      servers.set(bound, server);
      return bound;
    },
    claims,
    /** An attention record the backend decided (attention_notification on the desktop feed). */
    pushRecord(record) {
      for (const res of streams) res.write(`event: attention_notification\ndata: ${JSON.stringify(record)}\n\n`);
    },
    /** A record that is no longer active. */
    pushResolved(id) {
      for (const res of streams) res.write(`event: attention_resolved\ndata: ${JSON.stringify({ id, reason: 'answered' })}\n\n`);
    },
    /** The agent's data changed (companion_changed on the desktop feed). */
    pushChanged(revision, reason = 'items') {
      for (const res of streams) res.write(`event: companion_changed\ndata: ${JSON.stringify({ type: 'companion_changed', revision, reason })}\n\n`);
    },
    async close() {
      const closing = [...servers.values()];
      servers.clear();
      for (const server of closing) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  };
}

function createFakes(state, options) {
  let nextContentsId = 1;

  class FakeWebContents extends EventEmitter {
    constructor() {
      super();
      this.id = nextContentsId++;
      this.sent = [];
      this.url = '';
      this.destroyed = false;
      this.reloads = 0;
      // The top frame, as an IPC event's senderFrame names it.
      const contents = this;
      this.mainFrame = { get url() { return contents.url; } };
    }
    send(channel, ...args) { this.sent.push([channel, ...args]); }
    getURL() { return this.url; }
    isDestroyed() { return this.destroyed; }
    getZoomFactor() { return 1; }
    setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
    reload() { this.reloads += 1; }
    openDevTools() { state.log.push('webContents.openDevTools'); }
    // Keyboard focus: one webContents at a time, as in Chromium.
    focus() { state.focusedContents = this; }
    isFocused() { return state.focusedContents === this; }
  }

  class BrowserWindow extends EventEmitter {
    constructor(windowOptions) {
      super();
      this.options = windowOptions;
      this.webContents = new FakeWebContents();
      this.loads = [];
      this.destroyed = false;
      this.maximized = false;
      this.shown = false;
      this.normalBounds = { x: windowOptions.x ?? 0, y: windowOptions.y ?? 0, width: windowOptions.width, height: windowOptions.height };
      this.contentView = { addChildView() {}, removeChildView() {} };
      state.windows.push(this);
    }
    static getFocusedWindow() { return state.focused && !state.focused.destroyed ? state.focused : null; }
    static fromWebContents(contents) { return state.windows.find((win) => win.webContents === contents && !win.destroyed) ?? null; }
    static getAllWindows() { return state.windows.filter((win) => !win.destroyed); }
    // A closed window's webContents is gone: Electron throws "Object has been destroyed".
    async loadURL(url) {
      if (this.destroyed) throw new Error('Object has been destroyed');
      this.loads.push(url); this.webContents.url = url;
    }
    async loadFile(file, loadOptions) {
      if (this.destroyed) throw new Error('Object has been destroyed');
      this.loads.push({ file, ...loadOptions }); this.webContents.url = `file://${file}`;
    }
    maximize() { this.maximized = true; }
    isMaximized() { return this.maximized; }
    getNormalBounds() { return { ...this.normalBounds }; }
    getContentSize() { return [this.normalBounds.width, this.normalBounds.height]; }
    show() { this.shown = true; }
    hide() { this.shown = false; }
    isVisible() { return this.shown; }
    setSkipTaskbar(value) { this.skipTaskbar = value; }
    focus() { state.focused = this; }
    isMinimized() { return false; }
    restore() {}
    isDestroyed() { return this.destroyed; }
    setVibrancy() {}
    close() {
      const closing = event();
      this.emit('close', closing);
      if (closing.defaultPrevented) return;
      this.destroyed = true;
      this.webContents.destroyed = true;
      if (state.focused === this) state.focused = null;
      this.emit('closed');
    }
  }

  class Notification extends EventEmitter {
    constructor(notificationOptions) {
      super();
      this.options = notificationOptions;
      this.shown = false;
      this.closed = false;
      state.notifications.push(this);
    }
    static isSupported() { return state.notificationsSupported; }
    show() { this.shown = true; }
    setSkipTaskbar(value) { this.skipTaskbar = value; }
    close() { this.closed = true; this.emit('close'); }
  }

  // The menu-bar / notification-area icon (the `tray` option): what main does
  // with it. A method named in state.trayFailing ('new': the constructor)
  // throws, as when the OS refuses the icon.
  const trayCall = (name) => {
    if (state.trayFailing.has(name)) throw new Error(`Tray ${name} failed`);
  };
  class Tray extends EventEmitter {
    constructor(image, guid) {
      super();
      trayCall('new');
      this.guid = guid;
      /** Icon file names, the first one it came up with. */
      this.images = [image.file];
      this.tooltips = [];
      /** The menus popped up, as templates. */
      this.popUps = [];
      this.contextMenus = [];
      this.destroyed = false;
      state.trays.push(this);
    }
    setImage(image) { trayCall('setImage'); this.images.push(image.file); }
    setToolTip(text) { trayCall('setToolTip'); this.tooltips.push(text); }
    popUpContextMenu(menu) { trayCall('popUpContextMenu'); this.popUps.push(menu.template); }
    setContextMenu(menu) { this.contextMenus.push(menu); }
    destroy() {
      state.log.push('tray.destroy');
      trayCall('destroy');
      this.destroyed = true;
    }
    isDestroyed() { trayCall('isDestroyed'); return this.destroyed; }
  }

  // A Browser pane's view: enough of it for browser:create, without a page.
  class WebContentsView {
    constructor() {
      const contents = new FakeWebContents();
      Object.assign(contents, {
        async loadURL(url) { contents.url = url; },
        getTitle() { return ''; },
        isLoading() { return false; },
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        session: { setPermissionRequestHandler() {} },
        close() { contents.destroyed = true; },
      });
      this.webContents = contents;
      state.views.push(this);
    }
    setVisible() {}
    setBackgroundColor() {}
    setBounds() {}
  }

  const paths = { userData: state.userData, home: state.home };
  const app = Object.assign(new EventEmitter(), {
    name: 'michi',
    isPackaged: options.mode === 'packaged',
    // Only macOS has a Dock (the `platform` option 'darwin').
    dock: options.platform === 'darwin'
      ? { hide() { state.log.push('dock.hide'); }, async show() { state.log.push('dock.show'); }, setIcon() {} }
      : undefined,
    commandLine: {
      switches: state.switches,
      getSwitchValue(name) { return state.switches.get(name) ?? ''; },
      appendSwitch(name, value) { state.switches.set(name, value); },
    },
    setPath(name, value) { paths[name] = value; state.log.push(`app.setPath:${name}`); },
    getPath(name) { return paths[name]; },
    getAppPath() { return state.appPath; },
    getVersion() { return '0.0.0-test'; },
    requestSingleInstanceLock() { return options.singleInstance !== false; },
    // Windows only: the toast id and the "Open Michi at login" item.
    setAppUserModelId(id) { state.appUserModelId = id; },
    getLoginItemSettings() { return { openAtLogin: false, wasOpenedAtLogin: false }; },
    setLoginItemSettings() {},
    whenReady() {
      if (!options.forkError) return state.ready;
      // Startup is to fail (forkError): its rejection is kept in bootError instead of going unhandled.
      return {
        then(onReady, onFailed) {
          const boot = state.ready.then(onReady, onFailed);
          boot.catch((error) => { state.bootError = error; });
          return boot;
        },
      };
    },
    exit(code) { state.log.push(`app.exit:${code}`); },
    relaunch(relaunchOptions) {
      state.log.push('app.relaunch');
      state.relaunches.push(relaunchOptions);
    },
    focus() {},
    // Electron's order (docs/api/app.md): before-quit, then every window is
    // asked to close; one that refuses cancels the quit; once all have closed,
    // will-quit, and then the app ends unless that is prevented too.
    quit() {
      state.log.push('app.quit');
      const quitting = event();
      this.emit('before-quit', quitting);
      if (quitting.defaultPrevented) return;
      for (const win of state.windows.filter((candidate) => !candidate.destroyed)) {
        win.close();
        if (!win.destroyed) { state.log.push('app.quit:cancelled'); return; }
      }
      const willQuit = event();
      this.emit('will-quit', willQuit);
      if (!willQuit.defaultPrevented) state.log.push('app.quit:done');
    },
  });

  const electron = {
    app,
    BrowserWindow,
    WebContentsView,
    Notification,
    Menu: {
      buildFromTemplate(template) { return { template }; },
      setApplicationMenu(menu) { state.menu = menu.template; },
    },
    ipcMain: {
      handle(channel, handler) {
        if (state.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
        state.handlers.set(channel, handler);
      },
      on(channel, listener) {
        if (state.listeners.has(channel)) throw new Error(`Second listener for '${channel}'`);
        state.listeners.set(channel, listener);
      },
    },
    dialog: {
      async showMessageBox(_win, box) {
        state.messageBoxes.push(box);
        return { response: state.messageBoxResponse };
      },
      async showOpenDialog() { return { canceled: true, filePaths: [] }; },
      async showSaveDialog() { return { canceled: true }; },
    },
    shell: {
      async openExternal(url) { state.log.push(`shell.openExternal:${url}`); },
      async openPath() { return ''; },
    },
    // Main listens for 'updated' (the Windows tray icon follows the taskbar theme).
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, shouldUseDarkColorsForSystemIntegratedUI: false, themeSource: 'system' }),
    // Without the `tray` option every image is empty, as for an icon file
    // missing from the package, so no Tray is ever made and closing the last
    // window works as without the icon. With it, a file that exists loads,
    // unless its name is in tray.missing.
    nativeImage: {
      createFromPath(file) {
        const shows = !!options.tray && fs.existsSync(file) && !(options.tray.missing ?? []).includes(path.basename(file));
        return { file: path.basename(file), isEmpty: () => !shows, setTemplateImage() {} };
      },
    },
    ...(options.tray ? { Tray } : {}),
    powerSaveBlocker: {
      start(type) { state.log.push(`powerSaveBlocker.start:${type}`); return 7; },
      stop(id) { state.log.push(`powerSaveBlocker.stop:${id}`); },
    },
    powerMonitor: state.powerMonitor,
    session: {
      defaultSession: {
        // React DevTools counts as installed, so dev launches never download it.
        extensions: { getAllExtensions: () => [{ id: 'fmkadmapgofadopljbjfkapdkoienihi', name: 'React Developer Tools' }] },
      },
    },
  };

  const pty = {
    spawn(file, args, spawnOptions) {
      const terminal = {
        file, args, options: spawnOptions, writes: [], resizes: [], killed: 0,
        dataListeners: [], exitListeners: [],
        onData(listener) { terminal.dataListeners.push(listener); },
        onExit(listener) { terminal.exitListeners.push(listener); },
        write(data) { terminal.writes.push(data); },
        resize(cols, rows) { terminal.resizes.push([cols, rows]); },
        kill() { terminal.killed += 1; },
        emitData(data) { for (const listener of terminal.dataListeners) listener(data); },
        emitExit(exitCode) { for (const listener of terminal.exitListeners) listener({ exitCode }); },
      };
      state.ptys.push(terminal);
      return terminal;
    },
  };

  const childProcess = {
    ...realChildProcess,
    execFile(file, ...args) {
      if (file !== '/usr/bin/open') return realChildProcess.execFile(file, ...args);
      state.log.push(`open:${JSON.stringify(args[0])}`);
      args.at(-1)(options.openError ?? null);
    },
    fork(entry, args, forkOptions) {
      // A backend that cannot be started: Node throws some spawn errors at once.
      if (options.forkError) throw options.forkError;
      const child = Object.assign(new EventEmitter(), {
        entry, args, options: forkOptions, signals: [],
        kill(signal) {
          child.signals.push(signal);
          state.log.push(`backend.kill:${signal}`);
          void state.backend.close().then(() => child.emit('exit', null, signal));
          return true;
        },
      });
      state.forks.push(child);
      state.backend.listen(Number(forkOptions.env.PORT)).catch((error) => state.log.push(`backend.listen:${error.code}`));
      return child;
    },
  };

  return {
    electron,
    modules: {
      electron,
      'node-pty': pty,
      child_process: childProcess,
      'node:child_process': childProcess,
      'fix-path': () => { state.log.push('fix-path'); },
      'electron-devtools-installer/dist/downloadChromeExtension': {
        async downloadChromeExtension() { throw new Error('React DevTools must not be downloaded in tests'); },
      },
    },
  };
}

function writeFiles(base, files = {}) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(base, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

/**
 * Loads a fresh copy of the main process. `mode`:
 * - 'packaged': an installed app whose bundle has backend/dist/server.js;
 * - 'unbundled': a production launch without that backend (the file:// fallback);
 * - 'dev': ELECTRON_DEV=1, the external Vite renderer and dev backend.
 * The process environment is replaced for the test's duration (no MICHI_*,
 * HOME in a temporary directory); `t.after` restores it and quits the app.
 * Opt-in, each off by default:
 * - `platform`: main runs as on 'darwin' or 'win32' (process.platform, and
 *   on 'darwin' a Dock whose hide/show go to the log);
 * - `tray`: true, or `{ failing, missing }`: icon files load, and `trays`
 *   lists the Tray doubles main made. `failing` names Tray methods that
 *   throw ('new': the constructor); `missing`, icon files that load empty;
 * - `forkError`: the backend fork throws it, so startup fails; `bootError`
 *   is then the error startup ended with.
 */
export async function startMain(t, options = {}) {
  assert(!active, 'one main process at a time');
  assert(fs.existsSync(mainEntry), `${path.relative(root, mainEntry)} is missing; run \`npm run electron:build-main\` first`);
  const mode = options.mode ?? 'dev';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-main-lifecycle-'));
  let markReady;
  const state = {
    dir,
    home: path.join(dir, 'home'),
    userData: path.join(dir, 'userData'),
    appPath: path.join(dir, 'app'),
    logDir: path.join(dir, 'logs'),
    ready: new Promise((resolve) => { markReady = resolve; }),
    log: [],
    windows: [],
    views: [],
    focused: null,
    focusedContents: null,
    notifications: [],
    notificationsSupported: true,
    messageBoxes: [],
    messageBoxResponse: 1,
    handlers: new Map(),
    listeners: new Map(),
    switches: new Map(),
    ptys: [],
    forks: [],
    menu: null,
    powerMonitor: new EventEmitter(),
    backend: createBackend(),
    trays: [],
    trayFailing: new Set(options.tray?.failing ?? []),
    relaunches: [],
    appUserModelId: undefined,
    bootError: undefined,
  };
  fs.mkdirSync(state.home, { recursive: true });
  fs.mkdirSync(state.userData, { recursive: true });
  writeFiles(state.home, options.homeFiles);
  writeFiles(state.userData, options.userDataFiles);
  if (mode === 'packaged') writeFiles(state.appPath, { 'backend/dist/server.js': '' });
  else fs.mkdirSync(state.appPath, { recursive: true });
  // The dev backend port (also the notification feed's port when no backend is bundled).
  const devBackendPort = await state.backend.listen(0);

  const savedEnv = { ...process.env };
  const savedArgv = [...process.argv];
  for (const key of Object.keys(process.env)) if (SANDBOXED_ENV.test(key)) delete process.env[key];
  Object.assign(process.env, {
    HOME: state.home,
    SHELL: '/bin/sh',
    MICHI_LOG_DIR: state.logDir,
    MICHI_NO_VIBRANCY: '1',
    MICHI_BACKEND_PORT: String(devBackendPort),
    ...(mode === 'dev' ? { ELECTRON_DEV: '1' } : {}),
    ...(typeof options.env === 'function' ? options.env(state) : options.env),
  });
  const savedPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (options.platform) Object.defineProperty(process, 'platform', { ...savedPlatform, value: options.platform });

  // The timeouts that have neither run nor been cleared, with their delays (runTimers).
  const timers = new Map();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = function trackedSetTimeout(callback, delay, ...args) {
    if (typeof callback !== 'function') return realSetTimeout(callback, delay, ...args);
    const timer = realSetTimeout(function runTimer() {
      timers.delete(timer);
      return callback.apply(this, args);
    }, delay);
    timers.set(timer, { delay, run: () => callback(...args) });
    return timer;
  };
  globalThis.clearTimeout = function trackedClearTimeout(timer) {
    timers.delete(timer);
    return realClearTimeout(timer);
  };
  const writes = { stdout: process.stdout.write, stderr: process.stderr.write };
  for (const stream of ['stdout', 'stderr']) {
    process[stream].write = function quietMainLog(chunk, ...rest) {
      if (typeof chunk === 'string' && ELOG_LINE.test(chunk)) return true;
      return writes[stream].call(this, chunk, ...rest);
    };
  }

  const fakes = createFakes(state, { ...options, mode });
  active = fakes;
  let disposed = false;
  const invokeFrom = async (channel, ipcEvent, ...args) => {
    const handler = state.handlers.get(channel);
    assert(handler, `no handler for ${channel}`);
    return handler(ipcEvent, ...args);
  };
  const ctx = {
    /** Mutable test state: focused, notificationsSupported, messageBoxResponse. */
    state,
    electron: fakes.electron,
    backend: state.backend,
    log: state.log,
    windows: state.windows,
    views: state.views,
    notifications: state.notifications,
    messageBoxes: state.messageBoxes,
    handlers: state.handlers,
    listeners: state.listeners,
    switches: state.switches,
    ptys: state.ptys,
    forks: state.forks,
    powerMonitor: state.powerMonitor,
    home: state.home,
    userData: state.userData,
    appPath: state.appPath,
    logDir: state.logDir,
    get menu() { return state.menu; },
    /** The Tray doubles main made (the `tray` option), oldest first. */
    trays: state.trays,
    /** The options of each app.relaunch(). */
    relaunches: state.relaunches,
    get appUserModelId() { return state.appUserModelId; },
    get bootError() { return state.bootError; },
    /** Resolves app.whenReady(); the boot sequence then runs. */
    ready() { markReady(); },
    /** Runs now the pending timeouts set for `delayMs`, as if that long had passed; returns how many ran. */
    runTimers(delayMs) {
      const due = [...timers].filter(([, timer]) => timer.delay === delayMs);
      for (const [handle, timer] of due) {
        timers.delete(handle);
        realClearTimeout(handle);
        timer.run();
      }
      return due.length;
    },
    async invoke(channel, sender, ...args) {
      return invokeFrom(channel, { sender, senderFrame: sender?.mainFrame }, ...args);
    },
    /** invoke with the whole event, e.g. a sender frame that is not the top one. */
    invokeFrom,
    send(channel, sender, ...args) {
      const listener = state.listeners.get(channel);
      assert(listener, `no listener for ${channel}`);
      listener({ sender }, ...args);
    },
    readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); },
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        // Teardown ends the app: confirm "Close anyway" for windows that still
        // run terminals. A confirmed window closes on its own; the quit it
        // cancelled does not resume, so quit again until it completes.
        state.messageBoxResponse = 0;
        fakes.electron.app.quit();
        await waitFor(() => {
          if (state.log.at(-1) === 'app.quit:cancelled' && state.windows.every((win) => win.destroyed)) fakes.electron.app.quit();
          return state.log.at(-1) === 'app.quit:done';
        }, 'the app to quit');
      } finally {
        await state.backend.close();
        for (const timer of timers.keys()) realClearTimeout(timer);
        globalThis.setTimeout = realSetTimeout;
        globalThis.clearTimeout = realClearTimeout;
        process.stdout.write = writes.stdout;
        process.stderr.write = writes.stderr;
        for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
        Object.assign(process.env, savedEnv);
        process.argv.splice(0, process.argv.length, ...savedArgv);
        Object.defineProperty(process, 'platform', savedPlatform);
        active = null;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  t.after(() => ctx.dispose());

  // The launch arguments stay until dispose, as in Electron: main reads them
  // at import and again once the app is ready (startupMode).
  process.argv.push(...(options.argv ?? []));
  for (const id of Object.keys(require.cache)) if (id.startsWith(distDir + path.sep)) delete require.cache[id];
  require(mainEntry);
  if (options.ready !== false) ctx.ready();
  return ctx;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
