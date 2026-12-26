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
  /** Namespace of the peer pods. Omit for the policy's own namespace. */
  namespace?: string;
  /** Pod labels of the peer. Omit to match every pod in `namespace`. */
  pods?: Selector;
  ports?: Port[];
}

export interface FqdnRule {
  hosts: string[];
  ports: Port[];
}

export interface CidrRule {
  cidr: string;
  ports: Port[];
}

export interface PolicyArgs {
  name: string;
  namespace: string;
  /** Pods the policy covers. Omit for every pod in the namespace. */
  selector?: Selector;
  ingressFrom?: PeerRule[];
  /** Cilium entities such as "host" or "kube-apiserver". */
  ingressEntities?: string[];
  egressTo?: PeerRule[];
  egressFqdns?: FqdnRule[];
  egressCidrs?: CidrRule[];
  egressEntities?: { entities: string[]; ports?: Port[] }[];
}

const toPorts = (ports: Port[] | undefined) =>
  ports?.length
    ? [{ ports: ports.map((p) => ({ port: String(p.port), protocol: p.protocol ?? "TCP" })) }]
    : undefined;

const peerSelector = (r: PeerRule, own: string) => ({ matchLabels: peerLabels(r, own) });

const peerLabels = (r: PeerRule, own: string): Selector => ({
  [NS_LABEL]: r.namespace ?? own,
  ...(r.pods ? Object.fromEntries(Object.entries(r.pods).map(([k, v]) => [`k8s:${k}`, v])) : {}),
});

export const DNS_EGRESS: PeerRule = {
  namespace: "kube-system",
  pods: { "k8s-app": "kube-dns" },
  ports: [{ port: 53, protocol: "UDP" }, { port: 53, protocol: "TCP" }],
};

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
      toPorts: toPorts(r.ports),
    })),
    ...(a.ingressEntities?.length ? [{ fromEntities: a.ingressEntities }] : []),
  ];
  const egress: object[] = [
    ...(a.egressTo ?? []).map((r) => ({
      toEndpoints: [peerSelector(r, a.namespace)],
      toPorts: toPorts(r.ports),
    })),
    ...(a.egressFqdns ?? []).map((r) => ({
      toFQDNs: r.hosts.map((h) => (h.includes("*") ? { matchPattern: h } : { matchName: h })),
      toPorts: toPorts(r.ports),
    })),
    ...(a.egressCidrs ?? []).map((r) => ({ toCIDR: [r.cidr], toPorts: toPorts(r.ports) })),
    ...(a.egressEntities ?? []).map((r) => ({ toEntities: r.entities, toPorts: toPorts(r.ports) })),
  ];
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: a.name, namespace: a.namespace },
    spec: {
      endpointSelector: a.selector ? { matchLabels: a.selector } : {},
      ingress: ingress.length ? ingress : [{}],
      egress: egress.length ? egress : [{}],
    },
  };
}

/** CustomResource args for a namespace whose name is only known at deploy time. */
export function ciliumPolicyArgs(namespace: pulumi.Input<string>, a: Omit<PolicyArgs, "namespace">) {
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: a.name, namespace },
    spec: pulumi.output(namespace).apply((n) => ciliumPolicy({ ...a, namespace: n }).spec),
  };
}
