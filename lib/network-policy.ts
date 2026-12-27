import * as pulumi from "@pulumi/pulumi";

export type Exposure = "public-facing" | "internal" | "infra";
export const EXPOSURE_LABEL = "exposure";

type Selector = Record<string, string>;

const NS_LABEL = "k8s:io.kubernetes.pod.namespace";

export interface Port {
  port: number;
  protocol?: "TCP" | "UDP";
}

export interface PeerRule {
  /** Namespace of the peer pods. Omit for the policy's own namespace, or "*" for any (needs `pods`). */
  namespace?: string;
  /** Pod labels of the peer. Omit to match every pod in `namespace`. */
  pods?: Selector;
  ports?: Port[];
  /** Mark the DNS peer so hostname rules can inspect its lookups. */
  dns?: boolean;
}

export interface FqdnRule {
  hosts: string[];
  ports: Port[];
}

export interface CidrRule {
  cidr: string;
  ports: Port[];
}

export interface EntityRule {
  entities: string[];
  ports?: Port[];
}

export interface EndpointSelector {
  matchLabels?: Selector;
  matchExpressions?: { key: string; operator: "In" | "NotIn" | "Exists" | "DoesNotExist"; values?: string[] }[];
}

export interface PolicyArgs {
  name: string;
  namespace: string;
  /** Pods the policy covers. Omit for every pod in the namespace. */
  selector?: EndpointSelector;
  ingressFrom?: PeerRule[];
  /** Cilium entities such as "host" or "kube-apiserver". */
  ingressEntities?: EntityRule[];
  egressTo?: PeerRule[];
  egressFqdns?: FqdnRule[];
  egressCidrs?: CidrRule[];
  egressEntities?: EntityRule[];
}

const toPorts = (r: { ports?: Port[] }) =>
  r.ports?.length
    ? [{ ports: r.ports.map((p) => ({ port: String(p.port), protocol: p.protocol ?? "TCP" })) }]
    : undefined;

const peerSelector = (r: PeerRule, own: string) => {
  const pods = r.pods ? Object.fromEntries(Object.entries(r.pods).map(([k, v]) => [`k8s:${k}`, v])) : {};
  if (r.namespace === "*") {
    if (!Object.keys(pods).length) throw new Error("a wildcard namespace needs pod labels");
    // A namespaced policy scopes label-only peers to its own namespace unless the namespace label is matched.
    return { matchLabels: pods, matchExpressions: [{ key: NS_LABEL, operator: "Exists" }] };
  }
  return { matchLabels: { [NS_LABEL]: r.namespace ?? own, ...pods } };
};

const dnsRules = { dns: [{ matchPattern: "*" }] };

export const DNS_EGRESS: PeerRule = {
  namespace: "kube-system",
  pods: { "k8s-app": "kube-dns" },
  ports: [{ port: 53, protocol: "UDP" }, { port: 53, protocol: "TCP" }],
  dns: true,
};

export const API_SERVER_EGRESS: EntityRule = { entities: ["kube-apiserver", "host"], ports: [{ port: 6443 }] };
export const API_SERVER_INGRESS: EntityRule = { entities: ["kube-apiserver", "host"] };

export const fromTraefik = (port: number): PeerRule => ({
  namespace: "traefik",
  pods: { "app.kubernetes.io/name": "traefik" },
  ports: [{ port }],
});

// An empty rule section still selects the pod, so the omitted direction stays default-deny.
export function ciliumPolicy(a: PolicyArgs) {
  const ingress: object[] = [
    ...(a.ingressFrom ?? []).map((r) => ({
      fromEndpoints: [peerSelector(r, a.namespace)],
      toPorts: toPorts(r),
    })),
    ...(a.ingressEntities ?? []).map((r) => ({ fromEntities: r.entities, toPorts: toPorts(r) })),
  ];
  // Hostname rules only work when Cilium's DNS proxy sees the lookups.
  const withDns = (a.egressFqdns?.length ?? 0) > 0;
  const egress: object[] = [
    ...(a.egressTo ?? []).map((r) => {
      const tp = toPorts(r);
      return {
        toEndpoints: [peerSelector(r, a.namespace)],
        toPorts: withDns && r.dns && tp ? [{ ...tp[0], rules: dnsRules }] : tp,
      };
    }),
    ...(a.egressFqdns ?? []).map((r) => ({
      toFQDNs: r.hosts.map((h) => (h.includes("*") ? { matchPattern: h } : { matchName: h })),
      toPorts: toPorts(r),
    })),
    ...(a.egressCidrs ?? []).map((r) => ({ toCIDR: [r.cidr], toPorts: toPorts(r) })),
    ...(a.egressEntities ?? []).map((r) => ({ toEntities: r.entities, toPorts: toPorts(r) })),
  ];
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: a.name, namespace: a.namespace },
    spec: {
      endpointSelector: a.selector ?? {},
      ingress: ingress.length ? ingress : [{}],
      egress: egress.length ? egress : [{}],
    },
  };
}

// Namespaces listed here enforce their rules; the rest get allow-all until they are added.
export const ENFORCED_NAMESPACES: ReadonlySet<string> = new Set<string>(["ntfy", "registry", "authelia", "joplin", "home-automation", "external-secrets", "onepassword-connect", "cert-manager", "cnpg-system", "observability", "otel-agent", "crowdsec", "forgejo", "netbird", "pulumi-operator", "traefik"]);

export function gatedPolicy(a: PolicyArgs, enforced: ReadonlySet<string> = ENFORCED_NAMESPACES) {
  const p = ciliumPolicy(a);
  if (enforced.has(a.namespace.replace(/-[0-9a-f]{8}$/, ""))) return p;
  return { ...p, spec: { ...p.spec, ingress: [{ fromEntities: ["all"] }], egress: [{ toEntities: ["all"] }] } };
}

/** CustomResource args for a namespace whose name is only known at deploy time. */
export function ciliumPolicyArgs(namespace: pulumi.Input<string>, a: Omit<PolicyArgs, "namespace">) {
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: a.name, namespace },
    spec: pulumi.output(namespace).apply((n) => gatedPolicy({ ...a, namespace: n }).spec),
  };
}
