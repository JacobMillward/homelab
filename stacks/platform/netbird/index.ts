import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as netbird from "@pulumi/netbird";
import * as crypto from "crypto";
import { DOMAIN } from "homelab-lib";
import { PlatformCtx } from "../context";
import { NetbirdServer } from "./server";
import { NetbirdRouter } from "./router";
import { configureNetbird } from "./config";
import { ForwardAuthSpec } from "../traefik";

interface NetbirdArgs {
  ctx: PlatformCtx;
  storageClassName: string;
  traefikIp: string;
  traefikInternalIp: pulumi.Input<string>;
  forwardAuthSpec: ForwardAuthSpec;
  netbirdOidcClientId: pulumi.Input<string>;
  netbirdOidcClientSecret: pulumi.Input<string>;
  /** Extra `<name>.internal` records. */
  meshHosts: { name: string; clusterIp: pulumi.Input<string> }[];
}

// A fresh deploy needs the server running before the API provider can create setup keys and routes.
export function setupNetbird(args: NetbirdArgs) {
  const { ctx, storageClassName, traefikIp, traefikInternalIp, forwardAuthSpec, netbirdOidcClientId, netbirdOidcClientSecret } = args;
  const config = new pulumi.Config();

  const server = new NetbirdServer(ctx, {
    storageClassName,
    traefikIp,
    forwardAuthSpec,
  });

  const managementUrl = `https://netbird.${DOMAIN}`;
  const pat = config.requireSecret("netbirdPat");

  const nbProvider = new netbird.Provider("netbird", {
    managementUrl,
    token: pat,
  });

  const nbConfig = configureNetbird(
    nbProvider,
    [server.serverDeployment, server.apiRoute],
    { clientId: netbirdOidcClientId, clientSecret: netbirdOidcClientSecret },
    traefikInternalIp,
    "jacob-laptop",
  );

  // Dex does not hot-reload its client secret; restart it after identityProvider, which depends on the Deployment existing.
  const oidcConfigHash = pulumi
    .all([netbirdOidcClientId, netbirdOidcClientSecret])
    .apply(([id, secret]) => crypto.createHash("sha256").update(`${id}:${secret}`).digest("hex"));

  new k8s.apps.v1.DeploymentPatch(
    "netbird-server-oidc-restart",
    {
      metadata: {
        name: server.serverDeployment.metadata.name,
        namespace: server.serverDeployment.metadata.namespace,
      },
      spec: {
        template: {
          metadata: { annotations: { "homelab.internal/oidc-config-hash": oidcConfigHash } },
        },
      },
    },
    { provider: ctx.k8sProvider, dependsOn: [nbConfig.identityProvider] },
  );

  new netbird.DnsRecord(
    "netbird-dashboard-dns",
    {
      name: `dashboard.internal.${DOMAIN}`,
      zoneId: nbConfig.dnsZoneId,
      type: "A",
      content: traefikInternalIp,
      ttl: 300,
    },
    { provider: nbProvider },
  );

  const registryDns = new netbird.DnsRecord(
    "registry-internal-dns",
    {
      name: `registry.internal.${DOMAIN}`,
      zoneId: nbConfig.dnsZoneId,
      type: "A",
      content: traefikInternalIp,
      ttl: 300,
    },
    { provider: nbProvider },
  );

  new netbird.DnsRecord(
    "hyperdx-internal-dns",
    {
      name: `hyperdx.internal.${DOMAIN}`,
      zoneId: nbConfig.dnsZoneId,
      type: "A",
      content: traefikInternalIp,
      ttl: 300,
    },
    { provider: nbProvider },
  );

  for (const h of args.meshHosts) {
    new netbird.DnsRecord(
      `${h.name}-internal-dns`,
      { name: `${h.name}.internal.${DOMAIN}`, zoneId: nbConfig.dnsZoneId, type: "A", content: h.clusterIp, ttl: 300 },
      { provider: nbProvider },
    );
  }

  new NetbirdRouter(ctx, {
    namespace: server.namespace,
    storageClassName,
    setupKey: nbConfig.setupKey,
  });

  return {
    dnsZoneId: nbConfig.dnsZoneId,
    managementUrl,
    pat,
    registryDns,
  };
}

