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
          kubeProxyReplacement: false,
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
