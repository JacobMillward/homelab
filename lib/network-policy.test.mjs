import { test } from "node:test";
import assert from "node:assert/strict";
import { ciliumPolicy, DNS_EGRESS } from "./network-policy.ts";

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
