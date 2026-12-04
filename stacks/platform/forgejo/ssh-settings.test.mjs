import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSshKeySizeSection, SSH_HOST_KEY_PATH, SSH_KEY_EXCHANGES } from "./ssh-settings.ts";

test("disables RSA and ECDSA user keys in the section Forgejo reads", () => {
  const s = buildSshKeySizeSection();
  assert.match(s, /^\[ssh\.minimum_key_sizes\]$/m);
  assert.match(s, /^RSA = -1$/m);
  assert.match(s, /^ECDSA = -1$/m);
  assert.doesNotMatch(s, /ED25519 = -1/);
});

test("host key is the mounted Ed25519 file", () => {
  assert.equal(SSH_HOST_KEY_PATH, "/etc/forgejo-ssh/ssh_host_ed25519_key");
});

test("offers only the hybrid key exchange", () => {
  assert.equal(SSH_KEY_EXCHANGES, "mlkem768x25519-sha256");
});
