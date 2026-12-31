import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as cloudflare from "@pulumi/cloudflare";
import * as netbird from "@pulumi/netbird";
import { COMPAT_TLS_SPEC, COMPAT_TLS_OPTION, entryPointsFor, ingressRoutes, dashboardAnnotations, Visibility } from "homelab-lib";

interface ForwardAuthSpec {
  address: string;
  trustForwardHeader: boolean;
  maxResponseBodySize: number;
  authResponseHeaders: string[];
}

export interface ApiBypassArgs {
  pathPrefix: string;
  rateLimit: { average: number; burst: number };
}

interface DnsRegistrarArgs {
  domain: string;
  managementUrl: pulumi.Output<string>;
  pat: pulumi.Output<string>;
  dnsZoneId: pulumi.Output<string>;
  traefikInternalIp: pulumi.Output<string>;
  cloudflareApiToken: pulumi.Output<string>;
  homeWanIp: pulumi.Output<string>;
  forwardAuthSpec: pulumi.Input<ForwardAuthSpec>;
}

export class DnsRegistrar {
  private netbirdProvider: netbird.Provider;
  private cloudflareProvider: cloudflare.Provider;
  private cloudflareZoneId: pulumi.Output<string>;
  private domain: string;
  private zoneId: pulumi.Output<string>;
  private traefikInternalIp: pulumi.Output<string>;
  private homeWanIp: pulumi.Output<string>;
  private forwardAuthSpec: pulumi.Input<ForwardAuthSpec>;

  constructor(args: DnsRegistrarArgs) {
    this.netbirdProvider = new netbird.Provider("netbird", {
      managementUrl: args.managementUrl,
      token: args.pat,
    });
    this.cloudflareProvider = new cloudflare.Provider("cloudflare", {
      apiToken: args.cloudflareApiToken,
    });
    this.cloudflareZoneId = cloudflare
      .getZoneOutput({ filter: { name: args.domain } }, { provider: this.cloudflareProvider })
      .apply((z) => z.id);
    this.domain = args.domain;
    this.zoneId = args.dnsZoneId;
    this.traefikInternalIp = args.traefikInternalIp;
    this.homeWanIp = args.homeWanIp;
    this.forwardAuthSpec = args.forwardAuthSpec;
  }

  private registerInternal(name: string, ip: pulumi.Input<string>) {
    return new netbird.DnsRecord(
      `${name}-dns`,
      {
        name: `${name}.internal.${this.domain}`,
        zoneId: this.zoneId,
        type: "A",
        content: ip,
        ttl: 300,
      },
      { provider: this.netbirdProvider },
    );
  }

  private registerPublic(name: string, ip: pulumi.Input<string>) {
    return new cloudflare.DnsRecord(
      `${name}-public-dns`,
      {
        zoneId: this.cloudflareZoneId,
        name: `${name}.${this.domain}`,
        type: "A",
        content: ip,
        proxied: false,
        ttl: 300,
      },
      { provider: this.cloudflareProvider },
    );
  }

  private createIngressRoute(
    name: string,
    opts: {
      host: string;
      namespace: pulumi.Input<string>;
      serviceName: pulumi.Input<string>;
      servicePort: number;
      parent: pulumi.Resource;
      androidCompat?: boolean;
      apiBypass?: ApiBypassArgs;
      podSelector?: string;
      auth?: false;
      visibility: Visibility;
    },
  ) {
    if (opts.androidCompat) {
      new k8s.apiextensions.CustomResource(
        `${name}-tls-compat`,
        {
          apiVersion: "traefik.io/v1alpha1",
          kind: "TLSOption",
          metadata: { name: COMPAT_TLS_OPTION, namespace: opts.namespace },
          spec: COMPAT_TLS_SPEC,
        },
        { parent: opts.parent },
      );
    }

    const autheliaMiddleware = opts.auth === false
      ? undefined
      : new k8s.apiextensions.CustomResource(
          `${name}-authelia-middleware`,
          {
            apiVersion: "traefik.io/v1alpha1",
            kind: "Middleware",
            metadata: { name: "authelia", namespace: opts.namespace },
            spec: { forwardAuth: this.forwardAuthSpec },
          },
          { parent: opts.parent },
        );

    const bypassDeps: pulumi.Resource[] = [];
    const bypassMiddlewares: string[] = [];
    if (opts.apiBypass) {
      const stripName = `${name}-strip-auth-headers`;
      const limitName = `${name}-ratelimit`;
      bypassDeps.push(
        // An empty value deletes the header, so a client cannot pose as an SSO user on the bypass route.
        new k8s.apiextensions.CustomResource(
          `${name}-strip-auth-headers`,
          {
            apiVersion: "traefik.io/v1alpha1",
            kind: "Middleware",
            metadata: { name: stripName, namespace: opts.namespace },
            spec: {
              headers: {
                customRequestHeaders: pulumi
                  .output(this.forwardAuthSpec)
                  .apply((s) => Object.fromEntries(s.authResponseHeaders.map((h) => [h, ""]))),
              },
            },
          },
          { parent: opts.parent },
        ),
        new k8s.apiextensions.CustomResource(
          `${name}-ratelimit`,
          {
            apiVersion: "traefik.io/v1alpha1",
            kind: "Middleware",
            metadata: { name: limitName, namespace: opts.namespace },
            spec: { rateLimit: { ...opts.apiBypass.rateLimit, period: "1s" } },
          },
          { parent: opts.parent },
        ),
      );
      bypassMiddlewares.push(stripName, limitName);
    }

    new k8s.apiextensions.CustomResource(
      `${name}-ingress`,
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: {
          name,
          namespace: opts.namespace,
          annotations: dashboardAnnotations(name, `https://${opts.host}`, opts.podSelector),
        },
        spec: {
          entryPoints: entryPointsFor(opts.visibility),
          routes: ingressRoutes({
            host: opts.host,
            serviceName: opts.serviceName,
            servicePort: opts.servicePort,
            authMiddleware: autheliaMiddleware && "authelia",
            apiBypass: opts.apiBypass && { pathPrefix: opts.apiBypass.pathPrefix, middlewares: bypassMiddlewares },
          }),
          tls: opts.androidCompat ? { options: { name: COMPAT_TLS_OPTION } } : {},
        },
      },
      { parent: opts.parent, dependsOn: [...(autheliaMiddleware ? [autheliaMiddleware] : []), ...bypassDeps] },
    );
  }

  expose(
    name: string,
    opts: {
      host: string;
      namespace: pulumi.Input<string>;
      serviceName: pulumi.Input<string>;
      servicePort: number;
      parent: pulumi.Resource;
      podSelector?: string;
      auth?: false;
      androidCompat?: boolean;
    },
  ) {
    this.createIngressRoute(name, { ...opts, visibility: "internal" });
    this.registerInternal(name, this.traefikInternalIp);
  }

  publish(
    name: string,
    opts: {
      host: string;
      namespace: pulumi.Input<string>;
      serviceName: pulumi.Input<string>;
      servicePort: number;
      parent: pulumi.Resource;
      androidCompat?: boolean;
      apiBypass?: ApiBypassArgs;
      podSelector?: string;
    },
  ) {
    this.createIngressRoute(name, { ...opts, visibility: "public" });
    this.registerPublic(name, this.homeWanIp);
  }
}
