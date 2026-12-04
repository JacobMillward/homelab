import { test } from "node:test";
import assert from "node:assert/strict";
import { WEBHOOK_CA_DURATION_HOURS as ca, WEBHOOK_LEAF_DURATION_HOURS as leaf } from "./eso-webhook-certs.ts";

// cert-manager renews at two thirds of the lifetime. The leaf only picks up a renewed
// CA when it is itself reissued, which must happen before the old CA expires.
test("a leaf is always reissued before a renewed CA's predecessor expires", () => {
  assert.ok(leaf * (2 / 3) < ca / 3, `leaf ${leaf}h, ca ${ca}h`);
});
