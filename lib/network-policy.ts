import * as pulumi from "@pulumi/pulumi";


type Selector = Record<string, string>;

const NS_LABEL = "k8s:io.kubernetes.pod.namespace";

export interface Port {
  port: number;
  endPort?: number;
  protocol?: "TCP" | "UDP";
}

export interface PeerRule {
  /** Namespace of the peer pods. Omit for the policy's own namespace, or "*" for any (needs `pods`). */
  namespace?: string;
  /** Pod labels of the peer. Omit to match every pod in `namespace`. */
  pods?: Selector;
  ports?: Port[];
  /** Allow only these requests. `path` is a regex over the path and query. Plain HTTP only. */
  http?: { method: string; path: string }[];
}

export interface FqdnRule {
  hosts: string[];
  ports: Port[];
}

export interface CidrRule {
  cidr: string;
  /** Ranges inside `cidr` that stay blocked. */
  except?: string[];
  ports: Port[];
  /** Inspect DNS sent to this resolver, so FQDN rules learn the answers. */
  dns?: boolean;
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
    ? [{ ports: r.ports.map((p) => ({ port: String(p.port), ...(p.endPort && { endPort: p.endPort }), protocol: p.protocol ?? "TCP" })) }]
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
  const egress: object[] = [
    ...(a.egressTo ?? []).map((r) => ({
      toEndpoints: [peerSelector(r, a.namespace)],
      toPorts: r.http ? [{ ...toPorts(r)![0], rules: { http: r.http } }] : toPorts(r),
    })),
    ...(a.egressFqdns ?? []).map((r) => ({
      toFQDNs: r.hosts.map((h) => (h.includes("*") ? { matchPattern: h } : { matchName: h })),
      toPorts: toPorts(r),
    })),
    ...(a.egressCidrs ?? []).map((r) => ({
      ...(r.except ? { toCIDRSet: [{ cidr: r.cidr, except: r.except }] } : { toCIDR: [r.cidr] }),
      toPorts: r.dns ? [{ ...toPorts(r)![0], rules: { dns: [{ matchPattern: "*" }] } }] : toPorts(r),
    })),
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

/** CustomResource args for a namespace whose name is only known at deploy time. */
export function ciliumPolicyArgs(namespace: pulumi.Input<string>, a: Omit<PolicyArgs, "namespace">) {
  return {
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: a.name, namespace },
    spec: pulumi.output(namespace).apply((n) => ciliumPolicy({ ...a, namespace: n }).spec),
  };
}

export const KUBE_API_LABEL = "kube-api";
/** "client" namespaces may call the API server. "webhook" ones may also be called by it. */
export type KubeApiAccess = "client" | "webhook";

export interface ScrapeTarget {
  namespace: string;
  port: number;
}

export interface ClusterwideArgs {
  /** Pods outside the baseline: namespaces with their own policy model, and pods awaiting one. */
  exempt: { namespaces: string[]; apps: string[] };
  scrape: ScrapeTarget[];
}

const NS_LABELS = "k8s:io.cilium.k8s.namespace.labels";
const nsPeer = (ns: string) => ({ matchLabels: { [NS_LABEL]: ns } });
const tcp = (...ports: number[]) => toPorts({ ports: ports.map((port) => ({ port })) });
const clusterwide = (name: string, spec: object) => ({
  apiVersion: "cilium.io/v2",
  kind: "CiliumClusterwideNetworkPolicy",
  metadata: { name },
  spec,
});

/**
 * Cluster-wide rules shared by every namespace. Each rule selects the same scope as the baseline,
 * because a rule that selects an exempt pod would switch on enforcement for it.
 */
export function clusterwidePolicies(a: ClusterwideArgs) {
  const scope = [
    { key: NS_LABEL, operator: "NotIn" as const, values: a.exempt.namespaces },
    ...(a.exempt.apps.length ? [{ key: "k8s:app", operator: "NotIn" as const, values: a.exempt.apps }] : []),
  ];
  const everyone = { matchExpressions: scope };
  const withLabel = (key: string, values: string[]) => ({
    matchExpressions: [{ key: `${NS_LABELS}.${key}`, operator: "In" as const, values }],
  });
  const apiPeers = ["kube-apiserver", "host"];
  const otel = nsPeer("otel-agent");
  const instances = { matchLabels: { "k8s:cnpg.io/podRole": "instance" } };

  return [
    clusterwide("baseline-deny", { endpointSelector: everyone, ingress: [{}], egress: [{}] }),
    clusterwide("allow-dns", {
      endpointSelector: everyone,
      egress: [{
        toEndpoints: [{ matchLabels: { [NS_LABEL]: "kube-system", "k8s:k8s-app": "kube-dns" } }],
        toPorts: [{
          ports: [{ port: "53", protocol: "UDP" }, { port: "53", protocol: "TCP" }],
          rules: { dns: [{ matchPattern: "*" }] },
        }],
      }],
    }),
    clusterwide("allow-kube-api-egress", {
      endpointSelector: withLabel(KUBE_API_LABEL, ["client", "webhook"]),
      egress: [{ toEntities: apiPeers, toPorts: tcp(6443) }],
    }),
    clusterwide("allow-kube-api-cnpg-instances", {
      endpointSelector: { ...instances, ...everyone },
      egress: [{ toEntities: apiPeers, toPorts: tcp(6443) }],
    }),
    // Setup and join jobs have no podRole label yet.
    clusterwide("allow-kube-api-cnpg-jobs", {
      endpointSelector: { matchExpressions: [{ key: "k8s:cnpg.io/jobRole", operator: "Exists" as const }, ...scope] },
      egress: [{ toEntities: apiPeers, toPorts: tcp(6443) }],
    }),
    clusterwide("allow-kube-api-webhook", {
      endpointSelector: withLabel(KUBE_API_LABEL, ["webhook"]),
      ingress: [{ fromEntities: apiPeers }],
    }),
    clusterwide("scrape-egress", {
      endpointSelector: otel,
      egress: [
        ...a.scrape.map((t) => ({ toEndpoints: [nsPeer(t.namespace)], toPorts: tcp(t.port) })),
        { toEndpoints: [{ ...instances, matchExpressions: [{ key: NS_LABEL, operator: "Exists" }] }], toPorts: tcp(9187) },
      ],
    }),
    ...a.scrape.map((t) =>
      clusterwide(`scrape-${t.namespace}`, {
        endpointSelector: { ...nsPeer(t.namespace), ...everyone },
        ingress: [{ fromEndpoints: [otel], toPorts: tcp(t.port) }],
      }),
    ),
    clusterwide("scrape-cnpg-instances", {
      endpointSelector: { ...instances, ...everyone },
      ingress: [{ fromEndpoints: [otel], toPorts: tcp(9187) }],
    }),
  ];
}
