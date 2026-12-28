import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as cloudflare from "@pulumi/cloudflare";
import { POD_CIDR, helmChart, goModule, DOMAIN, TRAEFIK_IP, TRAEFIK_PUBLIC_IP, HYBRID_TLS_SPEC, entryPointsFor, JOPLIN_NAMESPACE, HOME_AUTOMATION_NAMESPACE } from "homelab-lib";
import { PlatformCtx } from "./context";
import { AGENT_OTLP_ENDPOINT } from "./observability/agent-endpoint";

const chart = helmChart("traefik");
// Namespaces holding routes, middlewares or TLS options. A new app namespace must be added here to be served.
const ROUTED_NAMESPACES = [
  "traefik", "authelia", "forgejo", "netbird", "ntfy", "observability", "registry",
  JOPLIN_NAMESPACE, HOME_AUTOMATION_NAMESPACE,
];
const crowdsecPlugin = goModule("traefikCrowdsecPlugin");
// Runs on every request to the public entry points, so a new public route needs no wiring of its own.
const CROWDSEC_ENTRY_MIDDLEWARE = "traefik-crowdsec-bouncer@kubernetescrd";

export interface TraefikArgs {
  crowdsecBouncerApiKey: pulumi.Input<string>;
  cloudflareApiToken: pulumi.Input<string>;
  vpsIp: pulumi.Input<string>;
  vpsIpv6: pulumi.Input<string>;
}

export interface ForwardAuthSpec {
  address: string;
  trustForwardHeader: boolean;
  maxResponseBodySize: number;
  authResponseHeaders: string[];
}

export interface CrowdsecPluginSpec {
  enabled: boolean;
  crowdsecMode: string;
  streamStartupBlock: boolean;
  updateMaxFailure: number;
  crowdsecLapiKey: pulumi.Input<string>;
  crowdsecLapiHost: string;
  crowdsecLapiScheme: string;
}

export interface PublicDnsSpec {
  provider: cloudflare.Provider;
  zoneId: pulumi.Input<string>;
  ipv4: pulumi.Input<string>;
  ipv6: pulumi.Input<string>;
}

// Apps register their own hostname rather than Traefik holding a list of them.
export function createPublicDnsRecord(
  parent: pulumi.Resource,
  subdomain: string,
  dns: PublicDnsSpec,
) {
  for (const [suffix, type, content] of [
    ["dns", "A", dns.ipv4],
    ["dns-v6", "AAAA", dns.ipv6],
  ] as const) {
    new cloudflare.DnsRecord(
      `${subdomain}-${suffix}`,
      { zoneId: dns.zoneId, name: subdomain, type, content, proxied: false, ttl: 60 },
      { provider: dns.provider, parent },
    );
  }
}

export class Traefik extends pulumi.ComponentResource {
  readonly publicDns!: PublicDnsSpec;
  readonly loadBalancerIp: string;
  readonly internalIp: pulumi.Output<string>;
  readonly publicIp: pulumi.Output<string>;
  readonly forwardAuthSpec: ForwardAuthSpec;
  readonly crowdsecPluginSpec: CrowdsecPluginSpec;

  constructor(ctx: PlatformCtx, args: TraefikArgs) {
    super("platform:Traefik", "traefik", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });

    this.loadBalancerIp = TRAEFIK_IP;

    const ns = new k8s.core.v1.Namespace(
      "traefik",
      {
        metadata: { name: "traefik" },
      },
      { parent: this },
    );

    const release = new k8s.helm.v3.Release(
      "traefik",
      {
        name: "traefik",
        chart: chart.chart,
        version: chart.version,
        namespace: ns.metadata.name,
        repositoryOpts: {
          repo: chart.registryUrl,
        },
        values: {
          service: {
            spec: {
              loadBalancerIP: this.loadBalancerIp,
              // Cluster policy SNATs the client IP once Cilium is the CNI.
              externalTrafficPolicy: "Local",
            },
          },
          global: { checkNewVersion: false, sendAnonymousUsage: false },
          // Secret access is limited to the routed namespaces. The chart's secretResourceNames breaks Traefik's list/watch.
          rbac: { namespaced: true },
          providers: {
            kubernetesCRD: { namespaces: ROUTED_NAMESPACES },
            kubernetesIngress: { enabled: false },
          },
          experimental: {
            otlpLogs: true,
            plugins: {
              "crowdsec-bouncer": {
                moduleName: crowdsecPlugin.moduleName,
                version: crowdsecPlugin.version,
              },
            },
          },
          accessLog: {
            enabled: true,
            format: "json",
            otlp: {
              enabled: true,
              serviceName: "traefik",
              http: { enabled: true, endpoint: `${AGENT_OTLP_ENDPOINT}/v1/logs` },
            },
          },
          metrics: {
            prometheus: null,
            otlp: {
              enabled: true,
              serviceName: "traefik",
              http: { enabled: true, endpoint: `${AGENT_OTLP_ENDPOINT}/v1/metrics` },
            },
          },
          tracing: {
            serviceName: "traefik",
            otlp: {
              enabled: true,
              http: { enabled: true, endpoint: `${AGENT_OTLP_ENDPOINT}/v1/traces` },
            },
          },
          ports: {
            websecure: {
              asDefault: true,
            },
            // Reached only through the VPS tunnel's ClusterIP Service; never on the LoadBalancer.
            public: {
              port: 8444,
              expose: { default: false },
              exposedPort: 443,
              protocol: "TCP",
              proxyProtocol: { trustedIPs: [POD_CIDR] },
              http: { tls: { enabled: true }, middlewares: [CROWDSEC_ENTRY_MIDDLEWARE] },
            },
            // Client connections from the WAN forward land here; no PROXY protocol, so the client IP comes from the socket.
            direct: {
              port: 8445,
              expose: { default: false },
              exposedPort: 443,
              protocol: "TCP",
              http: { tls: { enabled: true }, middlewares: [CROWDSEC_ENTRY_MIDDLEWARE] },
            },
          },
        },
      },
      { parent: this },
    );

    // Wildcard cert for *.${domain} via Let's Encrypt DNS-01
    new k8s.apiextensions.CustomResource(
      "wildcard-cert",
      {
        apiVersion: "cert-manager.io/v1",
        kind: "Certificate",
        metadata: { name: "wildcard-tls", namespace: ns.metadata.name },
        spec: {
          secretName: "wildcard-tls",
          privateKey: { algorithm: "ECDSA", size: 256, rotationPolicy: "Always" },
          issuerRef: { name: "letsencrypt-prod", kind: "ClusterIssuer" },
          // *.${domain} doesn't cover two-level names like
          // z2m.internal.${domain} or dashboard.internal.${domain} —
          // wildcards only match one label.
          dnsNames: [`*.${DOMAIN}`, `*.internal.${DOMAIN}`],
        },
      },
      { parent: this },
    );

    // Set the wildcard cert as Traefik's default TLS certificate
    new k8s.apiextensions.CustomResource(
      "default-tls-store",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "TLSStore",
        metadata: { name: "default", namespace: ns.metadata.name },
        spec: {
          defaultCertificate: {
            secretName: "wildcard-tls",
          },
        },
      },
      {
        parent: this,
        dependsOn: [release],
      },
    );

    new k8s.apiextensions.CustomResource(
      "default-tls-options",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "TLSOption",
        metadata: { name: "default", namespace: ns.metadata.name },
        spec: HYBRID_TLS_SPEC,
      },
      {
        parent: this,
        dependsOn: [release],
      },
    );

    this.forwardAuthSpec = {
      address: "http://idp-authelia.authelia.svc.cluster.local/api/authz/forward-auth",
      trustForwardHeader: true,
      maxResponseBodySize: 8192,
      authResponseHeaders: ["Remote-User", "Remote-Groups", "Remote-Name", "Remote-Email"],
    };

    this.crowdsecPluginSpec = {
      enabled: true,
      crowdsecMode: "stream",
      streamStartupBlock: false,
      updateMaxFailure: -1,
      crowdsecLapiKey: args.crowdsecBouncerApiKey,
      crowdsecLapiHost: "crowdsec-service.crowdsec.svc.cluster.local:8080",
      crowdsecLapiScheme: "http",
    };

    new k8s.apiextensions.CustomResource(
      "crowdsec-middleware",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "Middleware",
        metadata: { name: "crowdsec-bouncer", namespace: ns.metadata.name },
        spec: { plugin: { "crowdsec-bouncer": this.crowdsecPluginSpec } },
      },
      { parent: this, dependsOn: [release] },
    );

    const autheliaRateLimitMiddleware = new k8s.apiextensions.CustomResource(
      "authelia-ratelimit-middleware",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "Middleware",
        metadata: { name: "ratelimit", namespace: "authelia" },
        spec: { rateLimit: { average: 10, period: "1s", burst: 20 } },
      },
      { parent: this },
    );

    new k8s.apiextensions.CustomResource(
      "authelia-ingress",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: { name: "authelia", namespace: "authelia" },
        spec: {
          entryPoints: entryPointsFor("public"),
          routes: [
            {
              match: `Host(\`auth.${DOMAIN}\`)`,
              kind: "Rule",
              services: [{ name: "idp-authelia", namespace: "authelia", port: 80 }],
              middlewares: [{ name: "ratelimit" }],
            },
          ],
          tls: {},
        },
      },
      { parent: this, dependsOn: [autheliaRateLimitMiddleware] },
    );

    const cloudflareProvider = new cloudflare.Provider(
      "cloudflare",
      { apiToken: args.cloudflareApiToken },
      { parent: this },
    );

    const cloudflareZone = cloudflare.getZoneOutput(
      { filter: { name: DOMAIN } },
      { provider: cloudflareProvider, parent: this },
    );

    this.publicDns = {
      provider: cloudflareProvider,
      zoneId: cloudflareZone.id,
      ipv4: args.vpsIp,
      ipv6: args.vpsIpv6,
    };

    // Static ID (chart fullname is "traefik" for this release name), not release.status - avoids an unknown-value cascade into wg-home-peer on every Traefik values change.
    const helmSvc = k8s.core.v1.Service.get(
      "traefik-helm-svc",
      pulumi.interpolate`${ns.metadata.name}/traefik`,
      { parent: this, dependsOn: [release] },
    );

    // ClusterIP service for internal apps (NetBird-only, not LAN-reachable)
    const internalSvc = new k8s.core.v1.Service(
      "traefik-internal",
      {
        metadata: {
          name: "traefik-internal",
          namespace: ns.metadata.name,
        },
        spec: {
          type: "ClusterIP",
          selector: helmSvc.spec.selector,
          ports: [{ name: "websecure", port: 443, targetPort: 8443 }],
        },
      },
      {
        parent: this,
        dependsOn: [release],
      },
    );

    this.internalIp = internalSvc.spec.clusterIP;

    // Target of the VPS tunnel: only routes that list the public entry point answer here.
    const publicSvc = new k8s.core.v1.Service(
      "traefik-public",
      {
        metadata: { name: "traefik-public", namespace: ns.metadata.name },
        spec: {
          type: "ClusterIP",
          selector: helmSvc.spec.selector,
          ports: [{ name: "public", port: 443, targetPort: 8444 }],
        },
      },
      { parent: this, dependsOn: [release] },
    );

    this.publicIp = publicSvc.spec.clusterIP;

    // Target of the WAN port forward. Local keeps the real client IP for CrowdSec.
    new k8s.core.v1.Service(
      "traefik-direct",
      {
        metadata: { name: "traefik-direct", namespace: ns.metadata.name },
        spec: {
          type: "LoadBalancer",
          loadBalancerIP: TRAEFIK_PUBLIC_IP,
          externalTrafficPolicy: "Local",
          selector: helmSvc.spec.selector,
          ports: [{ name: "direct", port: 443, targetPort: 8445 }],
        },
      },
      { parent: this, dependsOn: [release] },
    );
  }
}

