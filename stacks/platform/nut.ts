import { createHash } from "crypto";
import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as random from "@pulumi/random";
import { dockerImage, serviceNameAnnotation } from "homelab-lib";
import { PlatformCtx } from "./context";
import { buildNutConfig } from "./nut-config";

const PORT = 3493;
// Fixed because the node's own UPS client cannot resolve cluster names.
export const NUT_CLUSTER_IP = "10.96.34.93";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Serves the UPS plugged into the node over USB. */
export class Nut extends pulumi.ComponentResource {
  readonly namespace: k8s.core.v1.Namespace;

  constructor(ctx: PlatformCtx) {
    super("platform:Nut", "nut", {}, { providers: { kubernetes: ctx.k8sProvider } });
    const opts = { parent: this };
    const labels = { app: "nut" };

    this.namespace = new k8s.core.v1.Namespace(
      "nut",
      {
        metadata: {
          name: "nut",
          labels: {
            "pod-security.kubernetes.io/enforce": "privileged",
            "pod-security.kubernetes.io/audit": "privileged",
            "pod-security.kubernetes.io/warn": "privileged",
          },
        },
      },
      opts,
    );
    const metadata = { namespace: this.namespace.metadata.name };

    const primaryPassword = new random.RandomPassword("nut-primary-password", { length: 32, special: false }, opts).result;
    const config = new k8s.core.v1.Secret(
      "nut-config",
      {
        metadata,
        stringData: pulumi
          .all([primaryPassword, new pulumi.Config().requireSecret("nutMonitorPassword")])
          .apply(([p, m]) => buildNutConfig({ primaryPassword: p, monitorPassword: m })),
      },
      opts,
    );

    const upsc = { exec: { command: ["upsc", "cyberpower@localhost", "ups.status"] } };
    new k8s.apps.v1.Deployment(
      "nut",
      {
        metadata,
        spec: {
          replicas: 1,
          strategy: { type: "Recreate" },
          selector: { matchLabels: labels },
          template: {
            metadata: {
              labels,
              // The server reads its config only at start.
              annotations: { ...serviceNameAnnotation("nut"), "config-hash": config.stringData.apply((d) => sha256(JSON.stringify(d))) },
            },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  name: "nut",
                  image: dockerImage("nutUpsd"),
                  ports: [{ name: "nut", containerPort: PORT }],
                  // The USB driver needs the raw device, which moves when the cable is re-plugged.
                  securityContext: { privileged: true },
                  volumeMounts: [
                    { name: "config", mountPath: "/etc/nut/local", readOnly: true },
                    { name: "usb", mountPath: "/dev/bus/usb" },
                  ],
                  readinessProbe: { tcpSocket: { port: "nut" } },
                  livenessProbe: { ...upsc, initialDelaySeconds: 30, periodSeconds: 30, failureThreshold: 5 },
                  resources: { requests: { cpu: "10m", memory: "32Mi" }, limits: { memory: "128Mi" } },
                },
              ],
              volumes: [
                { name: "config", secret: { secretName: config.metadata.name } },
                { name: "usb", hostPath: { path: "/dev/bus/usb", type: "Directory" } },
              ],
            },
          },
        },
      },
      opts,
    );

    new k8s.core.v1.Service(
      "nut",
      {
        metadata: { ...metadata, name: "nut" },
        spec: { clusterIP: NUT_CLUSTER_IP, selector: labels, ports: [{ name: "nut", port: PORT, targetPort: PORT }] },
      },
      opts,
    );
  }
}
