import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as cloudflare from "@pulumi/cloudflare";
import { helmChart, goModule, DOMAIN, TRAEFIK_IP, TRAEFIK_PUBLIC_IP, TRAEFIK_MESH_IP, lbIpAnnotation, HYBRID_TLS_SPEC, entryPointsFor, JOPLIN_NAMESPACE, HOME_AUTOMATION_NAMESPACE, NAVIDROME_NAMESPACE, dashboardAnnotations } from "homelab-lib";
import { PlatformCtx } from "./context";
import { AGENT_OTLP_ENDPOINT } from "./observability/agent-endpoint";

const chart = helmChart("traefik");
// Namespaces holding routes, middlewares or TLS options. A new app namespace must be added here to be served.
const ROUTED_NAMESPACES = [
  "traefik", "authelia", "forgejo", "netbird", "ntfy", "observability", "registry",
  JOPLIN_NAMESPACE, HOME_AUTOMATION_NAMESPACE, NAVIDROME_NAMESPACE, "homepage",
];
const crowdsecPlugin = goModule("traefikCrowdsecPlugin");
// Runs on every request to the public entry point, so a new public route needs no wiring of its own.
const CROWDSEC_ENTRY_MIDDLEWARE = "traefik-crowdsec-bouncer@kubernetescrd";

// The default 60s covers the whole request body, which resets NetBird's gRPC streams and large uploads. A string, as the chart drops a numeric 0.
const NO_READ_TIMEOUT = { respondingTimeouts: { readTimeout: "0" } };

export interface TraefikArgs {
  crowdsecBouncerApiKey: pulumi.Input<string>;
  cloudflareApiToken: pulumi.Input<string>;
  homeWanIp: pulumi.Input<string>;
  /** Routed namespaces created elsewhere in this stack. */
  dependsOn: pulumi.Resource[];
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
}

// Apps register their own hostname rather than Traefik holding a list of them.
export function createPublicDnsRecord(
  parent: pulumi.Resource,
  subdomain: string,
  dns: PublicDnsSpec,
) {
  new cloudflare.DnsRecord(
    `${subdomain}-dns`,
    { zoneId: dns.zoneId, name: subdomain, type: "A", content: dns.ipv4, proxied: false, ttl: 60 },
    { provider: dns.provider, parent },
  );
}

export class Traefik extends pulumi.ComponentResource {
  readonly publicDns!: PublicDnsSpec;
  readonly loadBalancerIp: string;
  readonly internalIp: pulumi.Output<string>;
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
            annotations: lbIpAnnotation(this.loadBalancerIp),
            spec: {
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
          // CrowdSec reads the container log, which OTLP export turns off by default.
          additionalArguments: ["--accesslog.dualoutput=true"],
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
              transport: NO_READ_TIMEOUT,
            },
            // Internal routes. Only traefik-internal targets it, so no LoadBalancer serves them.
            mesh: {
              port: 8446,
              transport: NO_READ_TIMEOUT,
              expose: { default: false },
              protocol: "TCP",
              http: { tls: { enabled: true } },
            },
            // Only Homepage may reach it. It serves one read-only API path.
            hpapi: { port: 8447, expose: { default: false }, protocol: "TCP" },
            // Client connections from the WAN forward land here; no PROXY protocol, so the client IP comes from the socket.
            direct: {
              port: 8445,
              transport: NO_READ_TIMEOUT,
              expose: { default: false },
              exposedPort: 443,
              protocol: "TCP",
              http: { tls: { enabled: true }, middlewares: [CROWDSEC_ENTRY_MIDDLEWARE] },
            },
          },
        },
      },
      { parent: this, dependsOn: args.dependsOn },
    );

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
          // Wildcards match one label, so two-level internal names need their own SAN.
          dnsNames: [`*.${DOMAIN}`, `*.internal.${DOMAIN}`],
        },
      },
      { parent: this },
    );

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
        metadata: { name: "authelia", namespace: "authelia", annotations: dashboardAnnotations("authelia", `https://auth.${DOMAIN}`) },
        spec: {
          entryPoints: entryPointsFor("public"),
          routes: [
            // Only credential endpoints are limited: the login page loads dozens of files at once.
            {
              match: `Host(\`auth.${DOMAIN}\`) && PathRegexp(\`^/api/(firstfactor|secondfactor|reset-password)\`)`,
              kind: "Rule",
              priority: 100,
              services: [{ name: "idp-authelia", namespace: "authelia", port: 80 }],
              middlewares: [{ name: "ratelimit" }],
            },
            {
              match: `Host(\`auth.${DOMAIN}\`)`,
              kind: "Rule",
              priority: 10,
              services: [{ name: "idp-authelia", namespace: "authelia", port: 80 }],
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
      ipv4: args.homeWanIp,
    };

    // Static ID (chart fullname is "traefik" for this release name), not release.status -.
    const helmSvc = k8s.core.v1.Service.get(
      "traefik-helm-svc",
      pulumi.interpolate`${ns.metadata.name}/traefik`,
      { parent: this, dependsOn: [release] },
    );

    const internalSvc = new k8s.core.v1.Service(
      "traefik-internal",
      {
        metadata: {
          name: "traefik-internal",
          namespace: ns.metadata.name,
        },
        spec: {
          type: "ClusterIP",
          clusterIP: TRAEFIK_MESH_IP,
          selector: helmSvc.spec.selector,
          ports: [{ name: "websecure", port: 443, targetPort: 8446 }],
        },
      },
      {
        parent: this,
        dependsOn: [release],
        // clusterIP is immutable and the Service name is fixed.
        replaceOnChanges: ["spec.clusterIP"],
        deleteBeforeReplace: true,
      },
    );

    this.internalIp = internalSvc.spec.clusterIP;

    new k8s.core.v1.Service(
      "traefik-api",
      {
        metadata: { name: "traefik-api", namespace: ns.metadata.name },
        spec: { type: "ClusterIP", selector: helmSvc.spec.selector, ports: [{ name: "api", port: 8447, targetPort: 8447 }] },
      },
      { parent: this, dependsOn: [release] },
    );
    new k8s.apiextensions.CustomResource(
      "traefik-api-route",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: { name: "traefik-api", namespace: ns.metadata.name },
        spec: {
          entryPoints: ["hpapi"],
          routes: [{ match: "Path(`/api/overview`)", kind: "Rule", services: [{ name: "api@internal", kind: "TraefikService" }] }],
        },
      },
      { parent: this, dependsOn: [release] },
    );

    // Target of the WAN port forward. Local keeps the real client IP for CrowdSec.
    new k8s.core.v1.Service(
      "traefik-direct",
      {
        metadata: { name: "traefik-direct", namespace: ns.metadata.name, annotations: lbIpAnnotation(TRAEFIK_PUBLIC_IP) },
        spec: {
          type: "LoadBalancer",
          externalTrafficPolicy: "Local",
          selector: helmSvc.spec.selector,
          ports: [{ name: "direct", port: 443, targetPort: 8445 }],
        },
      },
      { parent: this, dependsOn: [release] },
    );
  }
}

