import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import { helmChart, serviceNameAnnotation } from "homelab-lib";
import { PlatformCtx } from "./context";

const chart = helmChart("cilium");

export class Cilium extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx) {
    super("platform:Cilium", "cilium", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });

    new k8s.helm.v3.Release(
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
          // BPF masquerade rewrote the source port and the NAS refused NFS (needs a port below 1024).
          bpf: { masquerade: false },
          // Pods that forward to ClusterIPs (netbird router, wg-home-peer) need per-packet LB.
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
          hubble: { relay: { enabled: true } },
        },
      },
      { parent: this },
    );
  }
}
