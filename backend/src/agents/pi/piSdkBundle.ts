// Native ESM sidecar: the SDK and provider adapters rely on import.meta.url.
// Keep all Pi modules in one bundle so extensions use the same runtime registry.
// @ts-ignore - native ESM bridge bundled by esbuild
export * as ai from './piNativeAi.mjs';
export * as core from '@earendil-works/pi-agent-core';
export * as coding from '@earendil-works/pi-coding-agent';
// @ts-ignore - typebox ships ESM-only types; esbuild resolves it
export * as typebox from 'typebox';
