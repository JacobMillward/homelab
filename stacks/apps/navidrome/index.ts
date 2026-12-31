import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import {
  dockerImage, DOMAIN, NAVIDROME_NAMESPACE, POD_CIDR, MEDIA_UID, MEDIA_GID, serviceNameAnnotation, ciliumPolicyArgs, fromTraefik,
} from "homelab-lib";
import { AppCtx } from "../app";

const PORT = 4533;
const LOGIN_BACKGROUND = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export class Navidrome extends pulumi.ComponentResource {
  constructor(ctx: AppCtx) {
    super("apps:Navidrome", "navidrome", {}, { providers: { kubernetes: ctx.provider } });

    const host = `music.${DOMAIN}`;
    const childOpts = { parent: this };

    const ns = new k8s.core.v1.Namespace("navidrome", { metadata: { name: NAVIDROME_NAMESPACE } }, childOpts);

    // Ingress from Traefik only. Egress stays default-deny apart from the clusterwide DNS rule.
    new k8s.apiextensions.CustomResource(
      "navidrome-policy",
      ciliumPolicyArgs(ns.metadata.name, {
        name: "default",
        ingressFrom: [fromTraefik(PORT), { namespace: "homepage", ports: [{ port: PORT }] }],
        // Artist images and bios come from the keyless Deezer and ListenBrainz agents.
        egressFqdns: [{
          hosts: ["api.deezer.com", "auth.deezer.com", "pipe.deezer.com", "*.dzcdn.net", "api.listenbrainz.org", "labs.api.listenbrainz.org"],
          ports: [{ port: 443 }],
        }],
      }),
      childOpts,
    );

    const data = new k8s.core.v1.PersistentVolumeClaim(
      "navidrome-data",
      {
        metadata: { namespace: ns.metadata.name },
        spec: {
          accessModes: ["ReadWriteOnce"],
          storageClassName: ctx.storageClassName,
          resources: { requests: { storage: "1Gi" } },
        },
      },
      childOpts,
    );

    const music = new k8s.core.v1.PersistentVolumeClaim(
      "navidrome-music",
      {
        metadata: { namespace: ns.metadata.name },
        spec: {
          accessModes: ["ReadWriteMany"],
          storageClassName: "",
          volumeName: ctx.synologyPvNames.apply((n) => n["music"]),
          resources: { requests: { storage: "1Gi" } },
        },
      },
      childOpts,
    );

    const labels = { app: "navidrome" };
    const probe = { httpGet: { path: "/ping", port: "http" } };

    new k8s.apps.v1.Deployment(
      "navidrome",
      {
        metadata: { namespace: ns.metadata.name },
        spec: {
          replicas: 1,
          strategy: { type: "Recreate" },
          selector: { matchLabels: labels },
          template: {
            metadata: { labels, annotations: serviceNameAnnotation("navidrome") },
            spec: {
              securityContext: { runAsNonRoot: true, runAsUser: MEDIA_UID, runAsGroup: MEDIA_GID, fsGroup: MEDIA_GID },
              containers: [
                {
                  name: "navidrome",
                  image: dockerImage("navidrome"),
                  ports: [{ name: "http", containerPort: PORT }],
                  livenessProbe: { ...probe, initialDelaySeconds: 30, periodSeconds: 20 },
                  readinessProbe: { ...probe, initialDelaySeconds: 10, periodSeconds: 10 },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    readOnlyRootFilesystem: true,
                    capabilities: { drop: ["ALL"] },
                  },
                  env: [
                    { name: "ND_MUSICFOLDER", value: "/music" },
                    { name: "ND_DATAFOLDER", value: "/data" },
                    { name: "ND_EXTAUTH_TRUSTEDSOURCES", value: POD_CIDR },
                    // Pins the header Navidrome reads for the client IP, so its login limiter sees real clients.
                    { name: "ND_CLIENTIPHEADER", value: "X-Forwarded-For" },
                    // NFS gives no file events, so scan hourly instead.
                    { name: "ND_SCANNER_WATCHERWAIT", value: "0" },
                    { name: "ND_SCANNER_SCHEDULE", value: "0 * * * *" },
                    { name: "ND_ENABLEEXTERNALSERVICES", value: "true" },
                    { name: "ND_AGENTS", value: "deezer,listenbrainz" },
                    // Last.fm needs a paid Pro key for metadata, and the usage report stays off.
                    { name: "ND_LASTFM_ENABLED", value: "false" },
                    { name: "ND_ENABLEINSIGHTSCOLLECTOR", value: "false" },
                    // The default login background is fetched from Unsplash.
                    { name: "ND_UILOGINBACKGROUNDURL", value: LOGIN_BACKGROUND },
                  ],
                  volumeMounts: [
                    { name: "data", mountPath: "/data" },
                    { name: "music", mountPath: "/music", readOnly: true },
                    { name: "tmp", mountPath: "/tmp" },
                  ],
                },
              ],
              volumes: [
                { name: "data", persistentVolumeClaim: { claimName: data.metadata.name } },
                { name: "music", persistentVolumeClaim: { claimName: music.metadata.name, readOnly: true } },
                { name: "tmp", emptyDir: {} },
              ],
            },
          },
        },
      },
      childOpts,
    );

    const svc = new k8s.core.v1.Service(
      "navidrome",
      {
        metadata: { name: "navidrome", namespace: ns.metadata.name },
        spec: { selector: labels, ports: [{ name: "http", port: PORT, targetPort: PORT }] },
      },
      childOpts,
    );

    ctx.dns.publish("music", {
      host,
      namespace: ns.metadata.name,
      serviceName: svc.metadata.name,
      servicePort: PORT,
      parent: this,
      // Android TLS offers no hybrid post-quantum group, so the hybrid-only default refuses Symfonium.
      androidCompat: true,
      apiBypass: { pathPrefix: "/rest/", rateLimit: { average: 50, burst: 100 } },
    });
  }
}
