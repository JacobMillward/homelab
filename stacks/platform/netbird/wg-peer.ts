import * as crypto from "crypto";
import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import { HOME_TUNNEL_ADDRESS, VPS_TUNNEL_IP, dockerImage, ciliumPolicy } from "homelab-lib";
import { PlatformCtx } from "../context";
import { buildForwardRules, wrapForwardPolicy, CLAMP_MSS } from "./forward-rules";
import { buildHomeWgConfig, WG_PRIVATE_KEY_PLACEHOLDER, WG_PSK_PLACEHOLDER } from "./wg-config";

export interface VpsTunnelArgs {
  namespace: k8s.core.v1.Namespace;
  vpsIp: pulumi.Input<string>;
  vpsWgPublicKey: pulumi.Input<string>;
  traefikIp: pulumi.Input<string>;
  forgejoSshIp: pulumi.Input<string>;
  otlpGatewayHost: pulumi.Input<string>;
}

export class VpsTunnel extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx, args: VpsTunnelArgs) {
    super("platform:netbird:VpsTunnel", "vps-tunnel", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });

    const { namespace, vpsIp, vpsWgPublicKey, traefikIp, forgejoSshIp, otlpGatewayHost } = args;

    const core = pulumi
      .all([traefikIp, forgejoSshIp])
      .apply(([https, ssh]) => wrapForwardPolicy(buildForwardRules([{ port: 443, dest: https }, { port: 22, dest: ssh }])));
    // The gateway has no fixed IP, so wg-quick resolves its Service name when the tunnel comes up.
    // Separate and non-fatal: a DNS hiccup must not take the public tunnel down with it.
    const otlp = pulumi.output(otlpGatewayHost).apply((gateway) =>
      buildForwardRules([{ port: 4318, dest: `$(getent hosts ${gateway} | awk '{print $1; exit}')` }]),
    );
    const wgConfig = pulumi.all([core, otlp, vpsWgPublicKey, vpsIp]).apply(([c, o, vpsPublicKey, ip]) =>
      buildHomeWgConfig({
        address: HOME_TUNNEL_ADDRESS,
        vpsPublicKey,
        vpsIp: ip,
        vpsTunnelIp: VPS_TUNNEL_IP,
        postUp: [`sysctl -w net.ipv4.ip_forward=1; ${CLAMP_MSS.up}; ${c.up}`, `${o.up} || true`],
        postDown: [`${c.down}; ${CLAMP_MSS.down}`, `${o.down} || true`],
      }),
    );
    // The config is only read at tunnel start, so a change has to roll the pod.
    const configHash = wgConfig.apply((c) => crypto.createHash("sha256").update(c).digest("hex"));

    const wgConfigTemplate = new k8s.core.v1.ConfigMap(
      "wg-home-config-template",
      {
        metadata: { name: "wg-home-config-template", namespace: namespace.metadata.name },
        data: { "wg0.conf": wgConfig },
      },
      { parent: this },
    );

    // Only what the tunnel forwards, plus the packages and tunnel endpoint it needs at start.
    new k8s.apiextensions.CustomResource(
      "wg-home-peer-policy",
      {
        apiVersion: "cilium.io/v2",
        kind: "CiliumNetworkPolicy",
        metadata: { name: "wg-home-peer", namespace: namespace.metadata.name },
        spec: pulumi.all([namespace.metadata.name, vpsIp]).apply(
          ([ns, ip]) =>
            ciliumPolicy({
              name: "wg-home-peer",
              namespace: ns,
              selector: { matchLabels: { app: "wg-home-peer" } },
              egressTo: [
                { namespace: "traefik", pods: { "app.kubernetes.io/name": "traefik" }, ports: [{ port: 8444 }] },
                { namespace: "forgejo", pods: { app: "forgejo" }, ports: [{ port: 2222 }] },
                { namespace: "observability", ports: [{ port: 4318 }] },
              ],
              egressFqdns: [{ hosts: ["dl-cdn.alpinelinux.org"], ports: [{ port: 80 }, { port: 443 }] }],
              egressCidrs: [{ cidr: `${ip}/32`, ports: [{ port: 51820, protocol: "UDP" }] }],
            }).spec,
        ),
      },
      { parent: this },
    );

    new k8s.apps.v1.Deployment(
      "wg-home-peer",
      {
        metadata: { name: "wg-home-peer", namespace: namespace.metadata.name },
        spec: {
          replicas: 1,
          // Recreate: two pods sharing this peer identity would fight over one WireGuard session.
          strategy: { type: "Recreate" },
          progressDeadlineSeconds: 120,
          selector: { matchLabels: { app: "wg-home-peer" } },
          template: {
            metadata: { labels: { app: "wg-home-peer" }, annotations: { "homelab.internal/wg-config-hash": configHash } },
            spec: {
              containers: [
                {
                  name: "wireguard",
                  image: dockerImage("netbirdWgPeer"),
                  command: [
                    "sh",
                    "-c",
                    "apk add --no-cache wireguard-tools iproute2 iptables && " +
                      "test -s /secrets/home-wg-private-key && test -s /secrets/home-wg-preshared-key && " +
                      `sed -e "s|${WG_PRIVATE_KEY_PLACEHOLDER}|$(cat /secrets/home-wg-private-key)|" ` +
                      `-e "s|${WG_PSK_PLACEHOLDER}|$(cat /secrets/home-wg-preshared-key)|" ` +
                      "/etc/wireguard-template/wg0.conf > /etc/wireguard/wg0.conf && " +
                      "chmod 0600 /etc/wireguard/wg0.conf && " +
                      "wg-quick up wg0 && " +
                      "trap 'wg-quick down wg0; exit 0' TERM INT && " +
                      "while :; do sleep 86400 & wait $!; done",
                  ],
                  securityContext: { privileged: true },
                  readinessProbe: {
                    exec: { command: ["sh", "-c", "wg show wg0 latest-handshakes | awk '{exit ($2==0)}'"] },
                    initialDelaySeconds: 15,
                    periodSeconds: 15,
                    failureThreshold: 3,
                  },
                  volumeMounts: [
                    { name: "wg-config-template", mountPath: "/etc/wireguard-template", readOnly: true },
                    { name: "wg-config-rendered", mountPath: "/etc/wireguard" },
                    { name: "home-wg-key", mountPath: "/secrets", readOnly: true },
                  ],
                },
              ],
              volumes: [
                { name: "wg-config-template", configMap: { name: wgConfigTemplate.metadata.name } },
                { name: "wg-config-rendered", emptyDir: {} },
                { name: "home-wg-key", secret: { secretName: "vps-secrets" } },
              ],
            },
          },
        },
      },
      { parent: this },
    );
  }
}
