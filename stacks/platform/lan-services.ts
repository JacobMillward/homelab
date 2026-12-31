import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import { PlatformCtx } from "./context";

export interface LanTarget {
  name: string;
  ip: string;
  port: number;
  /** Fixed, so DNS records have their content at preview. */
  clusterIp: string;
}

export interface LanHost {
  name: string;
  clusterIp: string;
}

/**
 * Cluster addresses for web UIs on the LAN. Routing their real addresses over NetBird would
 * capture every port on them, including the Pulumi state backend on the NAS.
 */
export class LanServices extends pulumi.ComponentResource {
  readonly hosts: LanHost[];

  constructor(ctx: PlatformCtx, targets: LanTarget[]) {
    super("platform:LanServices", "lan-services", {}, { providers: { kubernetes: ctx.k8sProvider } });
    const childOpts = { parent: this };

    const ns = new k8s.core.v1.Namespace("lan-services", { metadata: { name: "lan-services" } }, childOpts);

    this.hosts = targets.map((t) => {
      new k8s.core.v1.Service(
        `lan-${t.name}`,
        {
          // No pods back it, so there is no readiness to wait for.
          metadata: { name: t.name, namespace: ns.metadata.name, annotations: { "pulumi.com/skipAwait": "true" } },
          spec: { clusterIP: t.clusterIp, ports: [{ name: "https", port: 443, targetPort: t.port }] },
        },
        childOpts,
      );
      new k8s.discovery.v1.EndpointSlice(
        `lan-${t.name}`,
        {
          metadata: { name: t.name, namespace: ns.metadata.name, labels: { "kubernetes.io/service-name": t.name } },
          addressType: "IPv4",
          ports: [{ name: "https", port: t.port, protocol: "TCP" }],
          endpoints: [{ addresses: [t.ip] }],
        },
        childOpts,
      );
      return { name: t.name, clusterIp: t.clusterIp };
    });
  }
}
