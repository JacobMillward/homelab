import { test } from "node:test";
import assert from "node:assert/strict";
import { ciliumPolicy, gatedPolicy, DNS_EGRESS } from "./network-policy.ts";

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

test("dns egress targets kube-dns on both protocols", () => {
  const p = ciliumPolicy({ name: "n", namespace: "app", egressTo: [DNS_EGRESS] });
  assert.equal(p.spec.egress[0].toEndpoints[0].matchLabels["k8s:io.kubernetes.pod.namespace"], "kube-system");
  assert.equal(p.spec.egress[0].toPorts[0].ports.length, 2);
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

test("dns egress gets the dns proxy rule only when hostname rules exist", () => {
  const plain = ciliumPolicy({ name: "n", namespace: "app", egressTo: [DNS_EGRESS] });
  assert.equal(plain.spec.egress[0].toPorts[0].rules, undefined);
  const fq = ciliumPolicy({
    name: "n",
    namespace: "app",
    egressTo: [DNS_EGRESS],
    egressFqdns: [{ hosts: ["a.example.com"], ports: [{ port: 443 }] }],
  });
  assert.deepEqual(fq.spec.egress[0].toPorts[0].rules, { dns: [{ matchPattern: "*" }] });
});

test("an expression selector is passed through", () => {
  const p = ciliumPolicy({
    name: "n",
    namespace: "app",
    selector: { matchExpressions: [{ key: "app", operator: "In", values: ["a", "b"] }] },
  });
  assert.deepEqual(p.spec.endpointSelector.matchExpressions[0].values, ["a", "b"]);
});

test("a namespace outside the enforced set gets an allow-all policy", () => {
  const p = gatedPolicy({ name: "n", namespace: "app", egressTo: [DNS_EGRESS] }, new Set());
  assert.deepEqual(p.spec.ingress, [{ fromEntities: ["all"] }]);
  assert.deepEqual(p.spec.egress, [{ toEntities: ["all"] }]);
  assert.deepEqual(p.spec.endpointSelector, {});
});

test("an enforced namespace keeps its real rules", () => {
  const a = { name: "n", namespace: "app", egressTo: [DNS_EGRESS] };
  assert.deepEqual(gatedPolicy(a, new Set(["app"])), ciliumPolicy(a));
});

test("the gate ignores a Pulumi auto-name suffix", () => {
  const a = { name: "n", namespace: "joplin-3d17cbd8", egressTo: [DNS_EGRESS] };
  assert.deepEqual(gatedPolicy(a, new Set(["joplin"])), ciliumPolicy(a));
});
