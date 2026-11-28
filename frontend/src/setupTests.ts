// Vitest setup hook.
import { MotionGlobalConfig } from 'motion/react';
// Import the module, not the 'michi-shared' barrel: the barrel would load every shared
// module (shared/src/remoteCredentials among them) before a test's vi.mock of it can apply.
import { COMPANION_CHAT_NOTIFICATION_LEVEL_PATH } from '../../shared/src/companion';

// PrefsProvider tells the backend its chat notification level 500ms after it mounts
// (services/api/prefs putChatNotificationLevel). Many tests keep a provider mounted that long
// with services/api mocked but not that call: answer its path here, so no test reaches a real
// backend on :3000 and overwrites the level a dev backend keeps (W3-F3-review #2). A test that
// stubs fetch itself sees the call as usual.
const networkFetch = globalThis.fetch;
if (typeof networkFetch === 'function') {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    if (method === 'PUT' && new URL(url, 'http://localhost').pathname.endsWith(COMPANION_CHAT_NOTIFICATION_LEVEL_PATH)) {
      return Promise.resolve(new Response(typeof init?.body === 'string' ? init.body : '{}', {
        status: 200, headers: { 'Content-Type': 'application/json' },
      }));
    }
    // Every chat composer reads the review tray once (state/reviewDrafts.ts): an empty one, unless a test stubs it.
    if (method === 'GET' && new URL(url, 'http://localhost').pathname.endsWith('/api/review-drafts')) {
      return Promise.resolve(new Response('{"drafts":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return networkFetch(input, init);
  }) as typeof fetch;
}

// motion (motion.dev) animations finish instantly in tests, so AnimatePresence
// exits resolve on the next frame instead of after their real duration.
MotionGlobalConfig.skipAnimations = true;

// A synchronous React effect loop starves Vitest's timeout timer. Fail at
// React's diagnostic instead of leaving a worker spinning indefinitely.
const reportConsoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (args.some((arg) => typeof arg === 'string' && arg.includes('Maximum update depth exceeded'))) {
    throw new Error('Maximum update depth exceeded: check for unstable test props or an effect update loop.');
  }
  reportConsoleError(...args);
};

// Node 22+ ships a built-in `localStorage` (--localstorage-file) that shadows
// jsdom's implementation and lacks standard methods like `clear()`.  Provide a
// minimal Storage-compliant shim so tests can call `localStorage.clear()`.
const store: Record<string, string> = {};
const storage: Storage = {
  getItem: (k: string) => (k in store ? store[k] : null),
  setItem: (k: string, v: string) => { store[k] = String(v); },
  removeItem: (k: string) => { delete store[k]; },
  clear: () => { for (const k of Object.keys(store)) delete store[k]; },
  key: (i: number) => Object.keys(store)[i] ?? null,
  get length() { return Object.keys(store).length; },
};

Object.defineProperty(globalThis, 'localStorage', { value: storage, writable: true });

// jsdom does not implement ResizeObserver. Provide a no-op stub so components
// that use it (e.g. ContextMenu's auto-reposition logic) don't throw in tests.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom does not implement IntersectionObserver. Rich preview carousels need
// its lifecycle methods even when a test does not exercise viewport visibility.
if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '0px';
    readonly thresholds = [0];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] { return []; }
  };
}

// jsdom does not implement matchMedia. Mantine's provider (the Desk page's
// blocks) reads it on mount; a query that never matches is what a test
// without its own stub expects anyway. Tests that stub it still replace this.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

// jsdom lacks several layout APIs that ProseMirror/TipTap call during mount and
// coordinate mapping (the MentionEditor composer). Without these, mounting the
// editor throws `elementFromPoint is not a function` (TipTap's Placeholder
// viewport tracking). Stub them so the editor renders in tests.
if (typeof document !== 'undefined' && typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null;
}
if (typeof Range !== 'undefined') {
  const emptyRect = (): DOMRect => ({
    x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0,
    toJSON() { return {}; },
  });
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = emptyRect;
  }
  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = () =>
      ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} } as unknown as DOMRectList);
  }
}
