import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import { helmChart, serviceNameAnnotation, LB_POOL } from "homelab-lib";
import { PlatformCtx } from "./context";

const chart = helmChart("cilium");

export class Cilium extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx) {
    super("platform:Cilium", "cilium", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });

    const release = new k8s.helm.v3.Release(
      "cilium",
      {
        chart: chart.chart,
        version: chart.version,
        namespace: "kube-system",
        repositoryOpts: { repo: chart.registryUrl },
        values: {
          ipam: { mode: "kubernetes" },
          kubeProxyReplacement: true,
          // KubePrism, so the agent does not need kube-proxy to reach the API.
          k8sServiceHost: "localhost",
          k8sServicePort: 7445,
          // BPF masquerade moves the NFS source port above 1024, which the NAS export refuses.
          bpf: { masquerade: false },
          // Pods that forward to ClusterIPs (netbird router) need per-packet LB.
          socketLB: { hostNamespaceOnly: true },
          // Talos mounts cgroup2 and bpffs itself.
          cgroup: { autoMount: { enabled: false }, hostRoot: "/sys/fs/cgroup" },
          securityContext: {
            capabilities: {
              ciliumAgent: [
                "CHOWN", "KILL", "NET_ADMIN", "NET_RAW", "IPC_LOCK", "SYS_ADMIN",
                "SYS_RESOURCE", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID",
              ],
              cleanCiliumState: ["NET_ADMIN", "SYS_ADMIN", "SYS_RESOURCE"],
            },
          },
          operator: {
            replicas: 1,
            podAnnotations: serviceNameAnnotation("cilium-operator"),
          },
          podAnnotations: serviceNameAnnotation("cilium"),
          l2announcements: { enabled: true },
          hubble: {
            relay: { enabled: true },
            metrics: { enabled: ["drop:sourceContext=namespace;destinationContext=namespace"] },
            // Would-be drops only, so a week of them stays small.
            export: {
              static: {
                enabled: true,
                allowList: ['{"verdict":["AUDIT","DROPPED"]}'],
                fileMaxSizeMb: 20,
                fileMaxBackups: 5,
              },
            },
          },
        },
      },
      { parent: this },
    );

    // The CRDs are registered by the operator, so a first apply with the flag may need a second run.
    new k8s.apiextensions.CustomResource(
      "lb-ip-pool",
      {
        apiVersion: "cilium.io/v2",
        kind: "CiliumLoadBalancerIPPool",
        metadata: { name: "default-pool" },
        spec: { blocks: [{ start: LB_POOL.start, stop: LB_POOL.stop }] },
      },
      { parent: this, dependsOn: [release] },
    );

    new k8s.apiextensions.CustomResource(
      "l2-announcement",
      {
        apiVersion: "cilium.io/v2alpha1",
        kind: "CiliumL2AnnouncementPolicy",
        metadata: { name: "default" },
        // Node NIC only, so nothing is announced on the VLAN sub-interfaces.
        spec: { interfaces: ["^enp100s0$"], loadBalancerIPs: true },
      },
      { parent: this, dependsOn: [release] },
    );
  }
}
