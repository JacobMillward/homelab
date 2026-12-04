export const SSH_HOST_KEY_DIR = "/etc/forgejo-ssh";
export const SSH_HOST_KEY_FILE = "ssh_host_ed25519_key";
export const SSH_HOST_KEY_PATH = `${SSH_HOST_KEY_DIR}/${SSH_HOST_KEY_FILE}`;

export const SSH_KEY_EXCHANGES = "mlkem768x25519-sha256";

// Forgejo only reads key sizes from this section; -1 disables a type.
export function buildSshKeySizeSection(): string {
  return `[ssh.minimum_key_sizes]
RSA = -1
ECDSA = -1
ECDSA-SK = -1
`;
}
