import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import {
  ciliumPolicyArgs,
  PolicyArgs,
  PeerRule,
  JOPLIN_NAMESPACE,
  HOME_AUTOMATION_NAMESPACE,
  fromTraefik,
  helmRepoHosts,
  clusterwidePolicies,
  EXPOSURE_LABEL,
  KUBE_API_LABEL,
  Exposure,
  KubeApiAccess,
  ScrapeTarget,
  DOMAIN,
} from "homelab-lib";
import { PlatformCtx } from "./context";

// Where Traefik forwards: one entry per routed Service port.
const BACKENDS: PeerRule[] = [
  { namespace: "authelia", ports: [{ port: 9091 }] },
  { namespace: "forgejo", ports: [{ port: 3000 }] },
  { namespace: "ntfy", ports: [{ port: 8080 }] },
  { namespace: "registry", ports: [{ port: 5000 }] },
  { namespace: "netbird", ports: [{ port: 80 }] },
  { namespace: "observability", ports: [{ port: 3000 }, { port: 8000 }] },
  { namespace: JOPLIN_NAMESPACE, ports: [{ port: 22300 }] },
  { namespace: HOME_AUTOMATION_NAMESPACE, ports: [{ port: 8080 }] },
];
const NAS = "192.168.0.40/32";
const GITHUB = ["github.com", "*.githubusercontent.com"];
const CNPG_INSTANCES = { namespace: "*", pods: { "cnpg.io/podRole": "instance" } };

// Namespaces whose pods have no policy of their own yet, so the baseline must skip them.
const EXEMPT = { namespaces: ["kube-system", "longhorn-system"], apps: [] };
const SCRAPE: ScrapeTarget[] = [
  { namespace: "cert-manager", port: 9402 },
  { namespace: "traefik", port: 9100 },
  { namespace: "external-secrets", port: 8080 },
  { namespace: "onepassword-connect", port: 8080 },
  { namespace: "cnpg-system", port: 8080 },
  { namespace: "authelia", port: 9959 },
  { namespace: "ntfy", port: 9091 },
  { namespace: "registry", port: 5000 },
  { namespace: "crowdsec", port: 6060 },
  { namespace: "netbird", port: 9090 },
  { namespace: "forgejo", port: 3000 },
];

// Namespaces are fixed names, so a fresh cluster needs the owning components applied first.
export class NetworkPolicies extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx) {
    super("platform:NetworkPolicies", "network-policies", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });
    const opts = { parent: this };

    const exposure = (ns: string, e: Exposure, kubeApi?: KubeApiAccess) =>
      new k8s.core.v1.NamespacePatch(
        `exposure-${ns}`,
        { metadata: { name: ns, labels: { [EXPOSURE_LABEL]: e, ...(kubeApi && { [KUBE_API_LABEL]: kubeApi }) } } },
        opts,
      );
    const shared = clusterwidePolicies({ exempt: EXEMPT, scrape: SCRAPE }).map(
      (p) => new k8s.apiextensions.CustomResource(`clusterwide-${p.metadata.name}`, p, opts),
    );
    const policy = (ns: string, name: string, a: Omit<PolicyArgs, "namespace" | "name">) =>
      new k8s.apiextensions.CustomResource(
        `${ns}-${name}`,
        ciliumPolicyArgs(ns, { name, ...a }),
        // The shared rules must exist before a per-namespace policy stops repeating them.
        { ...opts, dependsOn: shared },
      );

    // These namespaces need only the shared rules, so they have no policy of their own.
    exposure("metallb-system", "infra", "webhook");
    exposure("kubelet-serving-cert-approver", "infra", "client");

    exposure("cert-manager", "infra", "webhook");
    policy("cert-manager", "default", {
      ingressFrom: [{}],
      egressTo: [{}],
      egressEntities: [{ entities: ["world"], ports: [{ port: 53 }, { port: 53, protocol: "UDP" }] }],
      egressFqdns: [{ hosts: ["acme-v02.api.letsencrypt.org", "api.cloudflare.com"], ports: [{ port: 443 }] }],
    });

    exposure("cnpg-system", "infra", "webhook");
    policy("cnpg-system", "default", {
      egressTo: [{ ...CNPG_INSTANCES, ports: [{ port: 5432 }, { port: 8000 }] }],
    });

    exposure("traefik", "public-facing", "client");
    policy("traefik", "default", {
      ingressEntities: [{ entities: ["world", "cluster", "host", "remote-node"], ports: [{ port: 8000 }, { port: 8443 }, { port: 8445 }] }],
      // Port 8444 trusts PROXY protocol headers, so only the VPS tunnel pods may reach it.
      ingressFrom: [{ namespace: "netbird", pods: { app: "wg-home-peer" }, ports: [{ port: 8444 }] }],
      // Traefik downloads the CrowdSec plugin at start.
      egressFqdns: [{ hosts: ["plugins.traefik.io", ...GITHUB, "codeload.github.com"], ports: [{ port: 443 }] }],
      egressTo: [
        { namespace: "crowdsec", ports: [{ port: 8080 }] },
        { namespace: "otel-agent", ports: [{ port: 4317 }, { port: 4318 }] },
        ...BACKENDS,
      ],
    });

    exposure("crowdsec", "infra", "client");
    policy("crowdsec", "default", {
      ingressFrom: [{}, fromTraefik(8080)],
      egressTo: [{}],
      egressFqdns: [{ hosts: ["*.crowdsec.net", "raw.githubusercontent.com", "release-assets.githubusercontent.com"], ports: [{ port: 443 }] }],
    });

    exposure("forgejo", "public-facing");
    policy("forgejo", "app", {
      selector: { matchLabels: { app: "forgejo" } },
      ingressFrom: [
        fromTraefik(3000),
        { pods: { app: "forgejo-runner" }, ports: [{ port: 3000 }] },
        { pods: { app: "forgejo-runner-image-builder" }, ports: [{ port: 3000 }] },
      ],
      egressTo: [
        { pods: { "cnpg.io/cluster": "forgejo-pg" }, ports: [{ port: 5432 }] },
        { namespace: "traefik", ports: [{ port: 8443 }] },
      ],
      egressFqdns: [{ hosts: ["github.com"], ports: [{ port: 443 }] }],
    });
    // The bootstrap job writes users to the database and stores the admin token as a Secret.
    policy("forgejo", "bootstrap", {
      selector: { matchLabels: { app: "forgejo-bootstrap" } },
      egressTo: [
        { pods: { "cnpg.io/cluster": "forgejo-pg" }, ports: [{ port: 5432 }] },
        // Registering the Authelia login source fetches its OIDC discovery through the public name.
        { namespace: "traefik", ports: [{ port: 8443 }] },
      ],
      egressEntities: [{ entities: ["kube-apiserver", "host"], ports: [{ port: 6443 }] }],
    });
    policy("forgejo", "pg", {
      selector: { matchLabels: { "cnpg.io/cluster": "forgejo-pg" } },
      ingressFrom: [
        { pods: { app: "forgejo" }, ports: [{ port: 5432 }] },
        { pods: { app: "forgejo-bootstrap" }, ports: [{ port: 5432 }] },
        { pods: { "cnpg.io/cluster": "forgejo-pg" } },
        { namespace: "cnpg-system" },
      ],
      egressTo: [{ pods: { "cnpg.io/cluster": "forgejo-pg" } }],
    });
    // Hosts the Renovate, typecheck and image jobs reached in a traced run, plus the Helm repos Renovate polls.
    const runnerHosts = [
      ...GITHUB, "api.github.com", "codeload.github.com", "registry.npmjs.org", "code.forgejo.org", "data.forgejo.org",
      "dl-cdn.alpinelinux.org", "ghcr.io", "quay.io", "registry.k8s.io", "hub.docker.com", "index.docker.io",
      "registry-1.docker.io", "auth.docker.io", "production.cloudfront.docker.com", "get.pulumi.com", "api.pulumi.com",
      "registry.opentofu.org", "registry.terraform.io", "codeberg.org", "proxy.golang.org", ...helmRepoHosts(),
    ];
    for (const app of ["forgejo-runner", "forgejo-runner-image-builder"]) {
      policy("forgejo", app, {
        selector: { matchLabels: { app } },
        egressTo: [
          { pods: { app: "forgejo" }, ports: [{ port: 3000 }] },
          { namespace: "traefik", ports: [{ port: 8443 }] },
          { namespace: "registry", ports: [{ port: 5000 }] },
          { namespace: "ntfy", ports: [{ port: 8080 }] },
          { namespace: "otel-agent", ports: [{ port: 4317 }, { port: 4318 }] },
        ],
        egressFqdns: [{ hosts: runnerHosts, ports: [{ port: 443 }] }],
      });
    }

    exposure("netbird", "public-facing");
    policy("netbird", "server", {
      selector: { matchLabels: { app: "netbird-server" } },
      ingressEntities: [{ entities: ["world"], ports: [{ port: 3478, protocol: "UDP" }] }],
      ingressFrom: [
        fromTraefik(80),
        { pods: { app: "netbird-router" }, ports: [{ port: 80 }] },
      ],
      // Dex fetches Authelia's OIDC discovery through the public name, which resolves to Traefik.
      egressTo: [{ namespace: "traefik", ports: [{ port: 8443 }] }],
      egressFqdns: [{ hosts: ["pkgs.netbird.io"], ports: [{ port: 443 }] }],
    });
    policy("netbird", "dashboard", {
      selector: { matchLabels: { app: "netbird-dashboard" } },
      ingressFrom: [fromTraefik(80)],
    });
    // Direct WireGuard to peers and STUN need arbitrary UDP. The rest is the control plane and the routed cluster traffic.
    policy("netbird", "router", {
      selector: { matchLabels: { app: "netbird-router" } },
      ingressEntities: [{ entities: ["world"], ports: [{ port: 51820, protocol: "UDP" }] }],
      egressTo: [{ pods: { app: "netbird-server" }, ports: [{ port: 80 }, { port: 3478, protocol: "UDP" }] }],
      egressFqdns: [
        { hosts: [`netbird.${DOMAIN}`], ports: [{ port: 443 }, { port: 33443 }, { port: 3478, protocol: "UDP" }] },
      ],
      egressCidrs: ["9.9.9.9/32", "149.112.112.112/32"].map((cidr) => ({
        cidr,
        ports: [{ port: 53, protocol: "UDP" as const }, { port: 53 }],
      })),
      egressEntities: [
        { entities: ["world"], ports: [{ port: 1024, endPort: 65535, protocol: "UDP" }] },
        // Peers reach the service network through this pod, and NetBird ACLs decide what.
        { entities: ["cluster"] },
      ],
    });

    exposure("observability", "infra", "client");
    policy("observability", "default", {
      ingressFrom: [
        {},
        fromTraefik(3000),
        fromTraefik(8000),
        { namespace: "otel-agent", ports: [{ port: 4317 }, { port: 4318 }] },
      ],
      ingressEntities: [{ entities: ["cluster"], ports: [{ port: 4317 }, { port: 4318 }] }],
      egressTo: [{}, { namespace: "ntfy", ports: [{ port: 8080 }] }],
    });

    exposure("otel-agent", "infra", "client");
    // Scrape rules live in the cluster-wide policy. Longhorn is exempt from it, so it is listed here.
    policy("otel-agent", "default", {
      ingressEntities: [{ entities: ["cluster"], ports: [{ port: 4317 }, { port: 4318 }] }],
      egressTo: [
        { namespace: "observability", ports: [{ port: 4317 }, { port: 4318 }] },
        { namespace: "longhorn-system", ports: [{ port: 9500 }] },
      ],
      egressEntities: [{ entities: ["host", "remote-node"], ports: [{ port: 10250 }] }],
    });

    exposure("external-secrets", "infra", "webhook");
    policy("external-secrets", "default", {
      ingressFrom: [{}],
      egressTo: [{}, { namespace: "onepassword-connect", ports: [{ port: 8080 }] }],
    });

    exposure("onepassword-connect", "infra");
    policy("onepassword-connect", "default", {
      ingressFrom: [{ namespace: "external-secrets", ports: [{ port: 8080 }] }, {}],
      egressTo: [{}],
      egressFqdns: [{ hosts: ["*.1password.com", "*.1passwordservices.com"], ports: [{ port: 443 }] }],
    });

    exposure("pulumi-operator", "infra", "webhook");
    policy("pulumi-operator", "default", {
      ingressFrom: [{}],
      egressTo: [{}, { namespace: "traefik", ports: [{ port: 8000 }, { port: 8443 }] }],
      egressCidrs: [{ cidr: NAS, ports: [{ port: 3900 }] }],
      egressFqdns: [{
        hosts: [...GITHUB, `git.${DOMAIN}`, "registry.opentofu.org", "registry.terraform.io", "api.cloudflare.com", "api.github.com", "codeload.github.com", "ghcr.io", "get.pulumi.com", "api.pulumi.com", "registry.npmjs.org", "*.1password.com", ...helmRepoHosts()],
        ports: [{ port: 443 }],
      }],
    });
  }
}
