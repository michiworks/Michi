import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { resolveDefaultPiProvider } from "../src/services/resolveProvider";
import { OPENROUTER_FREE_PROVIDER_ID } from "../src/agents/pi/piProviders";

describe("resolveDefaultPiProvider", () => {
  test("falls back to the free provider when nothing is configured", () => {
    // A cloud user's keys live in this test's own data.db; a desktop caller would read ~/.michi/config.json.
    assert.equal(resolveDefaultPiProvider({}, undefined, "user-without-keys"), OPENROUTER_FREE_PROVIDER_ID);
  });
});
