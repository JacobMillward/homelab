import { test } from "node:test";
import assert from "node:assert/strict";
import { ciliumPolicy, clusterwidePolicies } from "./network-policy.ts";

test("a policy with no rules denies both directions", () => {
  const p = ciliumPolicy({ name: "deny", namespace: "x" });
  assert.deepEqual(p.spec.ingress, [{}]);
  assert.deepEqual(p.spec.egress, [{}]);
  assert.deepEqual(p.spec.endpointSelector, {});
});

test("a peer in the same namespace is scoped to that namespace", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    ingressFrom: [{ pods: { app: "db" }, ports: [{ port: 5432 }] }],
  });
  assert.deepEqual(p.spec.ingress[0].fromEndpoints, [
    { matchLabels: { "k8s:io.kubernetes.pod.namespace": "app", "k8s:app": "db" } },
  ]);
  assert.deepEqual(p.spec.ingress[0].toPorts, [{ ports: [{ port: "5432", protocol: "TCP" }] }]);
});

test("fqdn wildcards become matchPattern and plain names matchName", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressFqdns: [{ hosts: ["a.example.com", "*.example.org"], ports: [{ port: 443 }] }],
  });
  assert.deepEqual(p.spec.egress[0].toFQDNs, [
    { matchName: "a.example.com" },
    { matchPattern: "*.example.org" },
  ]);
});

test("no peer selector is ever empty, since an empty selector matches every pod", () => {
  const p = ciliumPolicy({ name: "n", namespace: "app", ingressFrom: [{}], egressTo: [{ namespace: "x" }] });
  for (const r of [...p.spec.ingress, ...p.spec.egress]) {
    for (const sel of [...(r.fromEndpoints ?? []), ...(r.toEndpoints ?? [])]) {
      assert.ok(Object.keys(sel.matchLabels).length > 0);
    }
  }
});

test("a wildcard namespace matches pods by label in every namespace", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressTo: [{ namespace: "*", pods: { "cnpg.io/podRole": "instance" }, ports: [{ port: 8000 }] }],
  });
  assert.deepEqual(p.spec.egress[0].toEndpoints, [
    {
      matchLabels: { "k8s:cnpg.io/podRole": "instance" },
      matchExpressions: [{ key: "k8s:io.kubernetes.pod.namespace", operator: "Exists" }],
    },
  ]);
});

test("a wildcard namespace without pod labels is rejected", () => {
  assert.throws(() => ciliumPolicy({ name: "n", namespace: "app", egressTo: [{ namespace: "*" }] }));
});

test("ingress entities carry their ports", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    ingressEntities: [{ entities: ["host", "kube-apiserver"], ports: [{ port: 10250 }] }],
  });
  assert.deepEqual(p.spec.ingress[0].fromEntities, ["host", "kube-apiserver"]);
  assert.deepEqual(p.spec.ingress[0].toPorts, [{ ports: [{ port: "10250", protocol: "TCP" }] }]);
});

test("an expression selector is passed through", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    selector: { matchExpressions: [{ key: "app", operator: "In", values: ["a", "b"] }] },
  });
  assert.deepEqual(p.spec.endpointSelector.matchExpressions[0].values, ["a", "b"]);
});

test("a port range sets endPort and keeps the protocol", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressEntities: [{ entities: ["world"], ports: [{ port: 1024, endPort: 65535, protocol: "UDP" }] }],
  });
  assert.deepEqual(p.spec.egress[0].toPorts, [{ ports: [{ port: "1024", endPort: 65535, protocol: "UDP" }] }]);
});

test("an empty exempt app list adds no app expression", () => {
  const p = clusterwidePolicies({ exempt: { namespaces: ["kube-system"], apps: [] }, scrape: [] })[0];
  assert.deepEqual(p.spec.endpointSelector.matchExpressions.map((e) => e.key), ["k8s:io.kubernetes.pod.namespace"]);
});

const cw = clusterwidePolicies({
  exempt: { namespaces: ["kube-system", "longhorn-system"], apps: ["wg-home-peer"] },
  scrape: [{ namespace: "ntfy", port: 9091 }, { namespace: "authelia", port: 9959 }],
});
const byName = (n) => cw.find((p) => p.metadata.name === n);
const scopeExprs = [
  { key: "k8s:io.kubernetes.pod.namespace", operator: "NotIn", values: ["kube-system", "longhorn-system"] },
  { key: "k8s:app", operator: "NotIn", values: ["wg-home-peer"] },
];
const ns = (n) => ({ matchLabels: { "k8s:io.kubernetes.pod.namespace": n } });
const tcp = (...ports) => [{ ports: ports.map((port) => ({ port: String(port), protocol: "TCP" })) }];

test("every clusterwide policy is a CiliumClusterwideNetworkPolicy", () => {
  for (const p of cw) {
    assert.equal(p.kind, "CiliumClusterwideNetworkPolicy");
    assert.equal(p.metadata.namespace, undefined);
  }
});

test("the baseline denies both directions outside the exempt scope", () => {
  const p = byName("baseline-deny");
  assert.deepEqual(p.spec.endpointSelector.matchExpressions, scopeExprs);
  assert.deepEqual(p.spec.ingress, [{}]);
  assert.deepEqual(p.spec.egress, [{}]);
});

test("dns is allowed through the proxy for every non-exempt pod", () => {
  const p = byName("allow-dns");
  assert.deepEqual(p.spec.endpointSelector.matchExpressions, scopeExprs);
  assert.deepEqual(p.spec.egress[0].toPorts[0].rules, { dns: [{ matchPattern: "*" }] });
  assert.equal(p.spec.egress[0].toPorts[0].ports.length, 2);
});

test("kube-api egress follows the namespace label, ingress only the webhook value", () => {
  const client = byName("allow-kube-api-egress");
  assert.deepEqual(client.spec.endpointSelector.matchExpressions, [
    { key: "k8s:io.cilium.k8s.namespace.labels.kube-api", operator: "In", values: ["client", "webhook"] },
  ]);
  assert.deepEqual(client.spec.egress[0].toPorts, tcp(6443));
  const hook = byName("allow-kube-api-webhook");
  assert.deepEqual(hook.spec.endpointSelector.matchExpressions[0].values, ["webhook"]);
  assert.deepEqual(hook.spec.ingress[0].fromEntities, ["kube-apiserver", "host"]);
});

test("database instances may call the API server in any namespace", () => {
  const p = byName("allow-kube-api-cnpg-instances");
  assert.deepEqual(p.spec.endpointSelector.matchLabels, { "k8s:cnpg.io/podRole": "instance" });
  assert.deepEqual(p.spec.egress[0].toEntities, ["kube-apiserver", "host"]);
  assert.deepEqual(p.spec.egress[0].toPorts, tcp(6443));
});

test("otel-agent may scrape each target, and each target admits otel-agent on its port", () => {
  const out = byName("scrape-egress");
  assert.deepEqual(out.spec.endpointSelector, ns("otel-agent"));
  assert.deepEqual(out.spec.egress[0].toEndpoints, [ns("ntfy")]);
  assert.deepEqual(out.spec.egress[0].toPorts, tcp(9091));
  const inn = byName("scrape-ntfy");
  assert.deepEqual(inn.spec.endpointSelector.matchLabels, ns("ntfy").matchLabels);
  assert.deepEqual(inn.spec.endpointSelector.matchExpressions, scopeExprs);
  assert.deepEqual(inn.spec.ingress[0].fromEndpoints, [ns("otel-agent")]);
  assert.deepEqual(inn.spec.ingress[0].toPorts, tcp(9091));
});

test("database instances admit the otel-agent scrape in any namespace", () => {
  const inn = byName("scrape-cnpg-instances");
  assert.deepEqual(inn.spec.endpointSelector.matchLabels, { "k8s:cnpg.io/podRole": "instance" });
  assert.deepEqual(inn.spec.ingress[0].toPorts, tcp(9187));
  const out = byName("scrape-egress");
  assert.ok(out.spec.egress.some((r) => JSON.stringify(r.toPorts) === JSON.stringify(tcp(9187))));
});

test("a cidr rule with dns set inspects DNS sent to it", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressCidrs: [{ cidr: "9.9.9.9/32", dns: true, ports: [{ port: 53, protocol: "UDP" }] }],
  });
  assert.deepEqual(p.spec.egress[0].toPorts, [
    { ports: [{ port: "53", protocol: "UDP" }], rules: { dns: [{ matchPattern: "*" }] } },
  ]);
});

test("http rules narrow a peer to the listed requests", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressTo: [{ namespace: "db", ports: [{ port: 80 }], http: [{ method: "GET", path: "/v1/nodes" }] }],
  });
  assert.deepEqual(p.spec.egress[0].toPorts, [
    { ports: [{ port: "80", protocol: "TCP" }], rules: { http: [{ method: "GET", path: "/v1/nodes" }] } },
  ]);
});

test("database setup jobs may call the API server", () => {
  const p = byName("allow-kube-api-cnpg-jobs");
  assert.deepEqual(p.spec.endpointSelector.matchExpressions, [{ key: "k8s:cnpg.io/jobRole", operator: "Exists" }, ...scopeExprs]);
  assert.deepEqual(p.spec.egress, [{ toEntities: ["kube-apiserver", "host"], toPorts: tcp(6443) }]);
});

test("a cidr rule with exceptions renders a cidr set", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressCidrs: [{ cidr: "0.0.0.0/0", except: ["10.0.0.0/8"], ports: [{ port: 443 }] }],
  });
  assert.deepEqual(p.spec.egress[0].toCIDRSet, [{ cidr: "0.0.0.0/0", except: ["10.0.0.0/8"] }]);
  assert.equal(p.spec.egress[0].toCIDR, undefined);
});
