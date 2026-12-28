import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as cloudflare from "@pulumi/cloudflare";
import * as netbird from "@pulumi/netbird";
import { COMPAT_TLS_SPEC, COMPAT_TLS_OPTION, entryPointsFor, Visibility } from "homelab-lib";

interface ForwardAuthSpec {
  address: string;
  trustForwardHeader: boolean;
  maxResponseBodySize: number;
  authResponseHeaders: string[];
}

interface DnsRegistrarArgs {
  domain: string;
  managementUrl: pulumi.Output<string>;
  pat: pulumi.Output<string>;
  dnsZoneId: pulumi.Output<string>;
  traefikInternalIp: pulumi.Output<string>;
  cloudflareApiToken: pulumi.Output<string>;
  vpsIp: pulumi.Output<string>;
  forwardAuthSpec: pulumi.Input<ForwardAuthSpec>;
  crowdsecPluginSpec: pulumi.Input<unknown>;
}

export class DnsRegistrar {
  private netbirdProvider: netbird.Provider;
  private cloudflareProvider: cloudflare.Provider;
  private cloudflareZoneId: pulumi.Output<string>;
  private domain: string;
  private zoneId: pulumi.Output<string>;
  private traefikInternalIp: pulumi.Output<string>;
  private vpsIp: pulumi.Output<string>;
  private forwardAuthSpec: pulumi.Input<ForwardAuthSpec>;
  private crowdsecPluginSpec: pulumi.Input<unknown>;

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
    this.vpsIp = args.vpsIp;
    this.forwardAuthSpec = args.forwardAuthSpec;
    this.crowdsecPluginSpec = args.crowdsecPluginSpec;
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

    const autheliaMiddleware = new k8s.apiextensions.CustomResource(
      `${name}-authelia-middleware`,
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "Middleware",
        metadata: { name: "authelia", namespace: opts.namespace },
        spec: { forwardAuth: this.forwardAuthSpec },
      },
      { parent: opts.parent },
    );

    const isPublic = opts.visibility === "public";
    const crowdsecMiddleware = isPublic
      ? new k8s.apiextensions.CustomResource(
          `${name}-crowdsec-middleware`,
          {
            apiVersion: "traefik.io/v1alpha1",
            kind: "Middleware",
            metadata: { name: "crowdsec-bouncer", namespace: opts.namespace },
            spec: { plugin: { "crowdsec-bouncer": this.crowdsecPluginSpec } },
          },
          { parent: opts.parent },
        )
      : undefined;

    new k8s.apiextensions.CustomResource(
      `${name}-ingress`,
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: { name, namespace: opts.namespace },
        spec: {
          entryPoints: entryPointsFor(opts.visibility),
          routes: [
            {
              match: `Host(\`${opts.host}\`)`,
              kind: "Rule",
              services: [{ name: opts.serviceName, port: opts.servicePort }],
              middlewares: [...(isPublic ? [{ name: "crowdsec-bouncer" }] : []), { name: "authelia" }],
            },
          ],
          tls: opts.androidCompat ? { options: { name: COMPAT_TLS_OPTION } } : {},
        },
      },
      { parent: opts.parent, dependsOn: crowdsecMiddleware ? [autheliaMiddleware, crowdsecMiddleware] : [autheliaMiddleware] },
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
    },
  ) {
    this.createIngressRoute(name, { ...opts, visibility: "public" });
    this.registerPublic(name, this.vpsIp);
  }
}
