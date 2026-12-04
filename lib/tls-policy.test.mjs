import { test } from "node:test";
import assert from "node:assert/strict";
import { HYBRID_TLS_SPEC, COMPAT_TLS_SPEC, COMPAT_TLS_OPTION } from "./tls-policy.ts";

test("the default policy allows only the hybrid group over TLS 1.3", () => {
  assert.deepEqual(HYBRID_TLS_SPEC, { minVersion: "VersionTLS13", curvePreferences: ["X25519MLKEM768"] });
});

test("the opt-out keeps TLS 1.3 and does not restrict groups", () => {
  assert.deepEqual(COMPAT_TLS_SPEC, { minVersion: "VersionTLS13" });
  assert.notEqual(COMPAT_TLS_OPTION, "default");
});
