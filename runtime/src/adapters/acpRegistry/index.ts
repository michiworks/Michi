// Public entry of ACP Registry agents (`internal/adapters/acpRegistry/index` of this package):
// the registry index and its cache, installability per platform, the
// installer and receipts, the update check, and the runtime an installed
// agent runs as.
export {
    ACP_REGISTRY_URL, BUILT_IN_REGISTRY_IDS, REGISTRY_USER_AGENT, RegistryFetchError,
    createRegistryClient, fetchRegistryDocument, isListedRegistryId, registryListings,
} from './registryClient';
export type { FetchLike, RegistryClient, RegistryClientOptions, RegistryListing, RegistrySnapshot } from './registryClient';
export { REGISTRY_PLATFORMS, RegistryFormatError, parsePackageSpec, parseRegistryIndex } from './schema';
export type {
    RegistryAgent, RegistryBinaryTarget, RegistryDistribution, RegistryIndex, RegistryPackageDistribution, RegistryPlatform,
} from './schema';
export { NPM_HOST, currentRegistryPlatform, installabilityFor, planHost } from './installability';
export type { InstallPlan, Installability, NotInstallableReason } from './installability';
export { ArchiveRejectedError, archiveFormatOf, extractArchive } from './archive';
export type { ArchiveFormat } from './archive';
export { InstallError, confirmationFor, containedCommand, installAgent, receiptCommandLine, removeAgent } from './installer';
export type { InstallConfirmation, InstallFailureReason, InstallPhase, InstallProgress, InstallerOptions } from './installer';
export { acpAgentsRoot, listReceipts, readReceipt, receiptPaths, sweepAgentsRoot } from './receipts';
export type { AcpAgentReceipt, InstallKind, ReceiptInitialize } from './receipts';
export { UPDATE_CHECK_INTERVAL_MS, checkForUpdates, confirmationReason, updateCheckDue } from './updateCheck';
export type { ConfirmationReason, UpdateState } from './updateCheck';
export { ACP_REGISTRY_ALLOW_TOKEN, registryIdOfRuntime, registryRuntimeId } from './runtimeIds';
export {
    ACP_AUTH_REQUIRED, createAcpRegistryRuntime, registryAgentAvailability, registryAgentFlavor,
    registryCapabilities, registryDescriptorOverride,
} from './registryRuntime';
export type { AcpRegistryRuntime, AcpRegistryRuntimeOptions, RegistryAuthState } from './registryRuntime';
