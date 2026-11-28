import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as acpErrors from "../src/adapters/acp/errors";
import * as kiroAcp from "../src/adapters/kiro/acpClient";

const ERROR_CLASSES = [
    "ACPError", "ACPNotRunningError", "ACPRequestNotSentError", "ACPProcessExitedError",
    "ACPSessionRecoveryRequiredError", "ACPNativeSessionMissingError", "ACPUnsupportedMethodError",
] as const;

describe("ACP errors", () => {
    test("the Kiro client re-exports the ACP core's classes, not copies", () => {
        for (const name of ERROR_CLASSES) assert.equal(kiroAcp[name], acpErrors[name], name);
    });

    test("errors carry their class name and RPC details", () => {
        const error = new acpErrors.ACPRequestNotSentError("not sent", { method: "session/prompt", sessionId: "s", rpcCode: -1, rpcData: { a: 1 } });
        assert.equal(error.name, "ACPRequestNotSentError");
        assert.ok(error instanceof acpErrors.ACPNotRunningError);
        assert.ok(error instanceof acpErrors.ACPError);
        assert.deepEqual({ method: error.method, sessionId: error.sessionId, rpcCode: error.rpcCode, rpcData: error.rpcData },
            { method: "session/prompt", sessionId: "s", rpcCode: -1, rpcData: { a: 1 } });
        assert.equal(new acpErrors.ACPError("bare").method, undefined);
    });
});
