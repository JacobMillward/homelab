export interface Forward {
  port: number;
  // An address, or a shell expression that wg-quick resolves when it brings the tunnel up.
  dest: string;
}

const rule = (op: "A" | "D", { port, dest }: Forward) =>
  [
    `iptables -t nat -${op} PREROUTING -p tcp --dport ${port} -j DNAT --to-destination ${dest}:${port}`,
    `iptables -${op} FORWARD -p tcp -d ${dest} --dport ${port} -j ACCEPT`,
    `iptables -t nat -${op} POSTROUTING -p tcp -d ${dest} --dport ${port} -j MASQUERADE`,
  ].join("; ");

export function buildForwardRules(forwards: Forward[]): { up: string; down: string } {
  return {
    up: forwards.map((f) => rule("A", f)).join("; "),
    down: forwards.map((f) => rule("D", f)).join("; "),
  };
}

// Pods send 1500-byte segments but the tunnel MTU is smaller, and the ICMP errors that would shrink them never reach the sender.
export const CLAMP_MSS = {
  up: "iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu",
  down: "iptables -t mangle -D FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu",
};

const ESTABLISHED = (op: "A" | "D") => `iptables -${op} FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`;

// Default-deny forwarding: only the listed forwards and their replies cross the pod.
export function wrapForwardPolicy(rules: { up: string; down: string }): { up: string; down: string } {
  return {
    up: `${ESTABLISHED("A")}; iptables -P FORWARD DROP; ${rules.up}`,
    down: `${rules.down}; ${ESTABLISHED("D")}; iptables -P FORWARD ACCEPT`,
  };
}
