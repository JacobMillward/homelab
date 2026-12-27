import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import {
  ciliumPolicyArgs,
  PolicyArgs,
  fromTraefik,
  helmRepoHosts,
  DNS_EGRESS,
  API_SERVER_EGRESS,
  API_SERVER_INGRESS,
  EXPOSURE_LABEL,
  Exposure,
  DOMAIN,
} from "homelab-lib";
import { PlatformCtx } from "./context";

const NAS = "192.168.0.40/32";
const GITHUB = ["github.com", "*.githubusercontent.com"];
const CNPG_INSTANCES = { namespace: "*", pods: { "cnpg.io/podRole": "instance" } };

// Namespaces are fixed names, so a fresh cluster needs the owning components applied first.
export class NetworkPolicies extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx) {
    super("platform:NetworkPolicies", "network-policies", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });
    const opts = { parent: this };

    const exposure = (ns: string, e: Exposure) =>
      new k8s.core.v1.NamespacePatch(
        `exposure-${ns}`,
        { metadata: { name: ns, labels: { [EXPOSURE_LABEL]: e } } },
        opts,
      );
    const policy = (ns: string, name: string, a: Omit<PolicyArgs, "namespace" | "name">) =>
      new k8s.apiextensions.CustomResource(
        `${ns}-${name}`,
        ciliumPolicyArgs(ns, { name, ...a }),
        opts,
      );

    exposure("cert-manager", "infra");
    policy("cert-manager", "default", {
      ingressFrom: [{}, { namespace: "otel-agent", ports: [{ port: 9402 }] }],
      ingressEntities: [API_SERVER_INGRESS],
      egressTo: [DNS_EGRESS, {}],
      egressEntities: [API_SERVER_EGRESS, { entities: ["world"], ports: [{ port: 53 }, { port: 53, protocol: "UDP" }] }],
      egressFqdns: [{ hosts: ["acme-v02.api.letsencrypt.org", "api.cloudflare.com"], ports: [{ port: 443 }] }],
    });

    exposure("cnpg-system", "infra");
    policy("cnpg-system", "default", {
      ingressFrom: [{ namespace: "otel-agent", ports: [{ port: 8080 }] }],
      ingressEntities: [API_SERVER_INGRESS],
      egressTo: [DNS_EGRESS, { ...CNPG_INSTANCES, ports: [{ port: 5432 }, { port: 8000 }] }],
      egressEntities: [API_SERVER_EGRESS],
    });

    exposure("traefik", "public-facing");
    policy("traefik", "default", {
      ingressEntities: [
        { entities: ["world", "cluster", "host", "remote-node"], ports: [{ port: 8000 }, { port: 8443 }, { port: 8444 }] },
      ],
      ingressFrom: [{ namespace: "otel-agent", ports: [{ port: 9100 }] }],
      egressTo: [
        DNS_EGRESS,
        { namespace: "crowdsec", ports: [{ port: 8080 }] },
        { namespace: "otel-agent", ports: [{ port: 4317 }, { port: 4318 }] },
      ],
      // Traefik downloads the CrowdSec plugin at start.
      egressFqdns: [{ hosts: ["plugins.traefik.io", ...GITHUB, "codeload.github.com"], ports: [{ port: 443 }] }],
      egressEntities: [
        API_SERVER_EGRESS,
        { entities: ["cluster"], ports: [80, 3000, 5000, 8000, 8080, 9091, 22300].map((port) => ({ port })) },
      ],
    });

    exposure("crowdsec", "infra");
    policy("crowdsec", "default", {
      ingressFrom: [{}, fromTraefik(8080), { namespace: "forgejo", ports: [{ port: 8080 }] }, { namespace: "otel-agent", ports: [{ port: 6060 }] }],
      egressTo: [DNS_EGRESS, {}],
      egressEntities: [API_SERVER_EGRESS],
      egressFqdns: [{ hosts: ["*.crowdsec.net", "raw.githubusercontent.com", "release-assets.githubusercontent.com"], ports: [{ port: 443 }] }],
    });

    exposure("forgejo", "public-facing");
    policy("forgejo", "app", {
      selector: { matchLabels: { app: "forgejo" } },
      ingressFrom: [
        fromTraefik(3000),
        { pods: { app: "forgejo-runner" }, ports: [{ port: 3000 }] },
        { pods: { app: "forgejo-runner-image-builder" }, ports: [{ port: 3000 }] },
        { namespace: "otel-agent", ports: [{ port: 3000 }] },
        { namespace: "netbird", pods: { app: "wg-home-peer" }, ports: [{ port: 2222 }] },
      ],
      ingressEntities: [{ entities: ["world", "remote-node"], ports: [{ port: 2222 }] }],
      egressTo: [
        DNS_EGRESS,
        { pods: { "cnpg.io/cluster": "forgejo-pg" }, ports: [{ port: 5432 }] },
        { namespace: "crowdsec", ports: [{ port: 8080 }] },
        { namespace: "traefik", ports: [{ port: 8443 }] },
      ],
      egressFqdns: [{ hosts: ["github.com"], ports: [{ port: 443 }] }],
    });
    policy("forgejo", "pg", {
      selector: { matchLabels: { "cnpg.io/cluster": "forgejo-pg" } },
      ingressFrom: [
        { pods: { app: "forgejo" }, ports: [{ port: 5432 }] },
        { pods: { "cnpg.io/cluster": "forgejo-pg" } },
        { namespace: "cnpg-system" },
        { namespace: "otel-agent", ports: [{ port: 9187 }] },
      ],
      egressTo: [DNS_EGRESS, { pods: { "cnpg.io/cluster": "forgejo-pg" } }],
      egressEntities: [API_SERVER_EGRESS],
    });
    // Hosts the Renovate, typecheck and image jobs reached in a traced run, plus the Helm repos Renovate polls.
    const runnerHosts = [
      ...GITHUB, "api.github.com", "codeload.github.com", "registry.npmjs.org", "code.forgejo.org", "data.forgejo.org",
      "dl-cdn.alpinelinux.org", "ghcr.io", "quay.io", "registry.k8s.io", "hub.docker.com", "index.docker.io",
      "registry-1.docker.io", "auth.docker.io", "production.cloudfront.docker.com", "get.pulumi.com", "api.pulumi.com",
      "registry.opentofu.org", "registry.terraform.io", "api.cloudflare.com", "api.github.com", "codeload.github.com", "codeberg.org", "proxy.golang.org", ...helmRepoHosts(),
    ];
    for (const app of ["forgejo-runner", "forgejo-runner-image-builder"]) {
      policy("forgejo", app, {
        selector: { matchLabels: { app } },
        egressTo: [
          DNS_EGRESS,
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
      ingressFrom: [
        fromTraefik(80),
        { namespace: "otel-agent", ports: [{ port: 9090 }] },
        { pods: { app: "netbird-router" }, ports: [{ port: 80 }] },
      ],
      egressTo: [DNS_EGRESS],
      egressFqdns: [{ hosts: ["pkgs.netbird.io"], ports: [{ port: 443 }] }],
    });
    policy("netbird", "dashboard", {
      selector: { matchLabels: { app: "netbird-dashboard" } },
      ingressFrom: [fromTraefik(80)],
      egressTo: [DNS_EGRESS],
    });
    // netbird-router and wg-home-peer forward traffic and stay unrestricted for now.

    exposure("observability", "infra");
    policy("observability", "default", {
      ingressFrom: [
        {},
        fromTraefik(3000),
        fromTraefik(8000),
        { namespace: "otel-agent", ports: [{ port: 4317 }, { port: 4318 }] },
      ],
      ingressEntities: [{ entities: ["cluster"], ports: [{ port: 4317 }, { port: 4318 }] }],
      egressTo: [DNS_EGRESS, {}, { namespace: "ntfy", ports: [{ port: 8080 }] }],
      egressEntities: [API_SERVER_EGRESS],
    });

    exposure("otel-agent", "infra");
    policy("otel-agent", "default", {
      ingressEntities: [{ entities: ["cluster"], ports: [{ port: 4317 }, { port: 4318 }] }],
      egressTo: [
        DNS_EGRESS,
        { namespace: "observability", ports: [{ port: 4317 }, { port: 4318 }] },
        { namespace: "cert-manager", ports: [{ port: 9402 }] },
        { namespace: "traefik", ports: [{ port: 9100 }] },
        { namespace: "longhorn-system", ports: [{ port: 9500 }] },
        { ...CNPG_INSTANCES, ports: [{ port: 9187 }] },
        { namespace: "external-secrets", ports: [{ port: 8080 }] },
        { namespace: "onepassword-connect", ports: [{ port: 8080 }] },
        { namespace: "cnpg-system", ports: [{ port: 8080 }] },
        { namespace: "authelia", ports: [{ port: 9959 }] },
        { namespace: "ntfy", ports: [{ port: 9091 }] },
        { namespace: "registry", ports: [{ port: 5000 }] },
        { namespace: "crowdsec", ports: [{ port: 6060 }] },
        { namespace: "netbird", ports: [{ port: 9090 }] },
        { namespace: "forgejo", ports: [{ port: 3000 }] },
      ],
      egressEntities: [API_SERVER_EGRESS, { entities: ["host", "remote-node"], ports: [{ port: 10250 }] }],
    });

    exposure("external-secrets", "infra");
    policy("external-secrets", "default", {
      ingressFrom: [{}, { namespace: "otel-agent", ports: [{ port: 8080 }] }],
      ingressEntities: [API_SERVER_INGRESS],
      egressTo: [DNS_EGRESS, {}, { namespace: "onepassword-connect", ports: [{ port: 8080 }] }],
      egressEntities: [API_SERVER_EGRESS],
    });

    exposure("onepassword-connect", "infra");
    policy("onepassword-connect", "default", {
      ingressFrom: [{ namespace: "external-secrets", ports: [{ port: 8080 }] }, {}, { namespace: "otel-agent", ports: [{ port: 8080 }] }],
      egressTo: [DNS_EGRESS, {}],
      egressFqdns: [{ hosts: ["*.1password.com", "*.1passwordservices.com"], ports: [{ port: 443 }] }],
    });

    exposure("pulumi-operator", "infra");
    policy("pulumi-operator", "default", {
      ingressFrom: [{}],
      ingressEntities: [API_SERVER_INGRESS],
      egressTo: [DNS_EGRESS, {}, { namespace: "traefik", ports: [{ port: 8000 }, { port: 8443 }] }],
      egressEntities: [API_SERVER_EGRESS],
      egressCidrs: [{ cidr: NAS, ports: [{ port: 3900 }] }],
      egressFqdns: [{
        hosts: [...GITHUB, `git.${DOMAIN}`, "registry.opentofu.org", "registry.terraform.io", "api.cloudflare.com", "api.github.com", "codeload.github.com", "get.pulumi.com", "api.pulumi.com", "registry.npmjs.org", "*.1password.com", ...helmRepoHosts()],
        ports: [{ port: 443 }],
      }],
    });
  }
}
