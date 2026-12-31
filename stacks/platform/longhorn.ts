import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import { helmChart, REPLICAS } from "homelab-lib";
import { PlatformCtx } from "./context";

const chart = helmChart("longhorn");
const snapshotChart = helmChart("snapshotController");

export class Longhorn extends pulumi.ComponentResource {
  readonly storageClassName = "longhorn";
  readonly noBackupStorageClassName = "longhorn-no-backup";
  readonly singleReplicaStorageClassName = "longhorn-single";

  constructor(ctx: PlatformCtx) {
    super("platform:Longhorn", "longhorn", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });

    const ns = new k8s.core.v1.Namespace(
      "longhorn-system",
      {
        metadata: {
          name: "longhorn-system",
          labels: {
            "pod-security.kubernetes.io/enforce": "privileged",
            "pod-security.kubernetes.io/audit": "privileged",
            "pod-security.kubernetes.io/warn": "privileged",
          },
        },
      },
      { parent: this },
    );

    const release = new k8s.helm.v3.Release(
      "longhorn",
      {
        chart: chart.chart,
        version: chart.version,
        namespace: ns.metadata.name,
        repositoryOpts: {
          repo: chart.registryUrl,
        },
        values: {
          // A count above the node count can never schedule, so volumes stay degraded.
          persistence: { defaultClassReplicaCount: REPLICAS },
          defaultSettings: {
            defaultReplicaCount: JSON.stringify({ v1: String(REPLICAS), v2: String(REPLICAS) }),
            // Without this a pod on a dead node keeps its volume, and no replacement starts.
            nodeDownPodDeletionPolicy: "delete-both-statefulset-and-deployment-pod",
            backupTarget: "nfs://192.168.0.40:/volume1/longhorn",
            nodeDrainPolicy: "always-allow",
          },
        },
      },
      { parent: this },
    );

    // Longhorn's csi-snapshotter sidecar loops on errors without these CRDs.
    new k8s.helm.v3.Release(
      "snapshot-controller",
      {
        chart: snapshotChart.chart,
        version: snapshotChart.version,
        namespace: ns.metadata.name,
        repositoryOpts: {
          repo: snapshotChart.registryUrl,
        },
      },
      { parent: this },
    );

    const recurringJobs:[string, string, number][] = [
      ["backup-daily", "0 2 * * *", 7],
      ["backup-weekly", "0 3 * * 0", 4],
      ["backup-monthly", "0 4 1 * *", 12],
    ];

    // Joins no group: its label keeps volumes out of "default", so backups skip them.
    const noBackupJob = new k8s.apiextensions.CustomResource(
      "telemetry-snapshot-cleanup",
      {
        apiVersion: "longhorn.io/v1beta2",
        kind: "RecurringJob",
        metadata: { name: "telemetry-snapshot-cleanup", namespace: ns.metadata.name },
        spec: { task: "snapshot-cleanup", cron: "0 5 * * *", retain: 0, concurrency: 1, groups: [] },
      },
      { parent: this, dependsOn: [release] },
    );

    new k8s.storage.v1.StorageClass(
      "longhorn-no-backup",
      {
        metadata: { name: this.noBackupStorageClassName },
        provisioner: "driver.longhorn.io",
        allowVolumeExpansion: true,
        reclaimPolicy: "Delete",
        volumeBindingMode: "Immediate",
        parameters: {
          numberOfReplicas: "1",
          staleReplicaTimeout: "30",
          fsType: "ext4",
          dataEngine: "v1",
          disableRevisionCounter: "true",
          backupTargetName: "default",
          recurringJobSelector: '[{"name":"telemetry-snapshot-cleanup","isGroup":false}]',
        },
      },
      { parent: this, dependsOn: [noBackupJob] },
    );

    // For data that replicates itself, such as a CNPG cluster. These fields are immutable.
    new k8s.storage.v1.StorageClass(
      "longhorn-single",
      {
        metadata: { name: this.singleReplicaStorageClassName },
        provisioner: "driver.longhorn.io",
        allowVolumeExpansion: true,
        reclaimPolicy: "Delete",
        volumeBindingMode: "WaitForFirstConsumer",
        parameters: {
          numberOfReplicas: "1",
          dataLocality: "strict-local",
          staleReplicaTimeout: "30",
          fsType: "ext4",
          dataEngine: "v1",
          backupTargetName: "default",
        },
      },
      { parent: this, dependsOn: [release] },
    );

    // Longhorn's own policy only admits its pods. Cilium enforces it, which blocks the metrics scrape.
    new k8s.networking.v1.NetworkPolicy(
      "longhorn-manager-metrics",
      {
        metadata: { name: "longhorn-manager-metrics", namespace: ns.metadata.name },
        spec: {
          podSelector: { matchLabels: { app: "longhorn-manager" } },
          policyTypes: ["Ingress"],
          ingress: [
            {
              from: [{
                namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "otel-agent" } },
              }],
              ports: [{ port: 9500, protocol: "TCP" }],
            },
          ],
        },
      },
      { parent: this, dependsOn: [release] },
    );

    for (const [name, cron, retain] of recurringJobs) {
      new k8s.apiextensions.CustomResource(
        name,
        {
          apiVersion: "longhorn.io/v1beta2",
          kind: "RecurringJob",
          metadata: { name, namespace: ns.metadata.name },
          spec: {
            task: "backup",
            cron,
            retain,
            concurrency: 1,
            groups: ["default"],
          },
        },
        { parent: this, dependsOn: [release] },
      );
    }
  }
}

