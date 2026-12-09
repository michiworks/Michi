import path from "path";
import { pathToFileURL } from "url";
import { applyOutboundProxyFromEnv } from "../../services/outboundProxy";
// The ESM bridge uses the built-in Models registry and re-exports compat.
// Keep the free-function signatures for the host and its injected test streams.
type PiAiRoot = typeof import("@earendil-works/pi-ai");
type PiAiModule = PiAiRoot & {
    getModel: (provider: string, id: string) => any;
    getModels: (provider?: string) => any[];
    streamSimple: (model: any, context: any, options?: any) => AsyncIterableIterator<any>;
};
type PiAgentCoreModule = typeof import("@earendil-works/pi-agent-core");

declare const __MICHIBUNDLE__: boolean | undefined;

const nativeDynamicImport = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;

let piAiPromise: Promise<PiAiModule> | null = null;
let piAgentCorePromise: Promise<PiAgentCoreModule> | null = null;

export async function loadPiAi(): Promise<PiAiModule> {
    if (!piAiPromise) {
        piAiPromise = loadPiAiModule();
    }
    return piAiPromise;
}

export async function loadPiAgentCore(): Promise<PiAgentCoreModule> {
    if (!piAgentCorePromise) {
        piAgentCorePromise = loadPiAgentCoreModule();
    }
    return piAgentCorePromise;
}

async function loadPiAiModule(): Promise<PiAiModule> {
    if (typeof __MICHIBUNDLE__ !== "undefined" && __MICHIBUNDLE__) {
        return (await loadPiBundle()).ai;
    }
    return nativeDynamicImport(pathToFileURL(path.join(__dirname, "piNativeAi.mjs")).href) as Promise<PiAiModule>;
}

async function loadPiAgentCoreModule(): Promise<PiAgentCoreModule> {
    if (typeof __MICHIBUNDLE__ !== "undefined" && __MICHIBUNDLE__) {
        return (await loadPiBundle()).core;
    }
    return nativeDynamicImport("@earendil-works/pi-agent-core") as Promise<PiAgentCoreModule>;
}

/**
 * Pi 1.5 no longer re-exports TypeBox's `Type` from pi-ai; tool authors import
 * it from `typebox` (the version pi-coding-agent pins). The bundle carries the
 * same instance the SDK uses.
 */
let typeboxPromise: Promise<{ Type: any }> | null = null;
export function loadPiTypebox(): Promise<{ Type: any }> {
    return typeboxPromise ??= typeof __MICHIBUNDLE__ !== "undefined" && __MICHIBUNDLE__
        ? loadPiBundle().then((bundle) => bundle.typebox)
        : nativeDynamicImport("typebox") as Promise<{ Type: any }>;
}

let bundledPi: Promise<any> | undefined;
export function loadPiBundle(): Promise<any> {
    return bundledPi ??= nativeDynamicImport(pathToFileURL(path.join(__dirname, 'pi-sdk', 'sdk.mjs')).href)
        .then((bundle) => {
            // The SDK's undici swaps in a direct global dispatcher as it loads.
            applyOutboundProxyFromEnv();
            return bundle;
        });
}
