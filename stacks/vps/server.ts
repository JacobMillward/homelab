import * as pulumi from "@pulumi/pulumi";
import * as cloudflare from "@pulumi/cloudflare";
import * as command from "@pulumi/command";
import * as hcloud from "@pulumi/hcloud";
import * as random from "@pulumi/random";
import { DOMAIN } from "homelab-lib";
import { getSnapshotId } from "./flatcar";
import { buildIgnitionConfig } from "./ignition";

const relayPort = 33443;

// wg genkey applies Curve25519 clamping; wg pubkey derives the public half.
// Output: "privateKey|publicKey". Runs once and is stored in Pulumi state.
const wgKeygenScript = `priv=$(wg genkey); pub=$(echo "$priv" | wg pubkey); echo -n "$priv|$pub"`;

export class VpsServer extends pulumi.ComponentResource {
  readonly ipv4Address: pulumi.Output<string>;
  readonly ipv6Address: pulumi.Output<string>;
  readonly vpsWgPublicKey: pulumi.Output<string>;
  readonly homeWgPrivateKey: pulumi.Output<string>;
  readonly homeWgPublicKey: pulumi.Output<string>;
  readonly wgPresharedKey: pulumi.Output<string>;
  readonly relayAuthSecret: pulumi.Output<string>;
  readonly relayAddress: pulumi.Output<string>;
  readonly stunAddress: pulumi.Output<string>;

  constructor() {
    super("vps:VpsServer", "vps");

    const config = new pulumi.Config();

    const hcloudToken = pulumi.unsecret(config.requireSecret("hetznerApiToken"));
    const cloudflareApiToken = config.requireSecret("cloudflareDnsEditApiToken");

    // ---------------------------------------------------------------------------
    // Secrets
    // ---------------------------------------------------------------------------

    const relaySecret = new random.RandomPassword(
      "relay-auth-secret",
      { length: 32, special: false },
      { parent: this },
    );

    // ---------------------------------------------------------------------------
    // WireGuard keypairs
    // ---------------------------------------------------------------------------

    const vpsKeys = new command.local.Command(
      "wg-vps-keypair",
      { create: wgKeygenScript, logging: "none" },
      {
        parent: this,
        additionalSecretOutputs: ["stdout"],
      },
    );
    const homeKeys = new command.local.Command(
      "wg-home-keypair",
      { create: wgKeygenScript, logging: "none" },
      {
        parent: this,
        additionalSecretOutputs: ["stdout"],
      },
    );

    const presharedKey = new command.local.Command(
      "wg-preshared-key",
      { create: 'echo -n "$(wg genpsk)"', logging: "none" },
      {
        parent: this,
        additionalSecretOutputs: ["stdout"],
      },
    );

    // ---------------------------------------------------------------------------
    // Ignition config (Flatcar first-boot provisioning)
    // ---------------------------------------------------------------------------

    const ignitionConfig = buildIgnitionConfig({
      vpsPrivateKey: vpsKeys.stdout.apply((s) => s.split("|")[0]),
      homePubKey: homeKeys.stdout.apply((s) => s.split("|")[1]),
      wgPresharedKey: presharedKey.stdout,
      relayAuthSecret: relaySecret.result,
      domain: `netbird.${DOMAIN}`,
      relayPort,
      cloudflareApiToken,
      otlpApiKey: config.requireSecret("otlpApiKey"),
    });

    // ---------------------------------------------------------------------------
    // Hetzner server
    // ---------------------------------------------------------------------------

    const hcloudProvider = new hcloud.Provider(
      "hcloud",
      { token: hcloudToken },
      { parent: this },
    );
    const providerOpts = { provider: hcloudProvider, parent: this };

    const firewall = new hcloud.Firewall(
      "edge-vps-fw",
      {
        rules: [
          {
            direction: "in",
            protocol: "tcp",
            port: String(relayPort),
            sourceIps: ["0.0.0.0/0", "::/0"],
            description: "NetBird relay (native TLS)",
          },
          {
            direction: "in",
            protocol: "udp",
            port: "3478",
            sourceIps: ["0.0.0.0/0", "::/0"],
            description: "STUN",
          },
          {
            direction: "in",
            protocol: "tcp",
            port: "443",
            sourceIps: ["0.0.0.0/0", "::/0"],
            description: "App-publish tunnel forward to home Traefik (not relay's own 443)",
          },
          {
            direction: "in",
            protocol: "tcp",
            port: "22",
            sourceIps: ["0.0.0.0/0", "::/0"],
            description: "Forgejo SSH, tunnelled to home",
          },
          {
            direction: "in",
            protocol: "udp",
            port: "51820",
            // WireGuard peers roam across networks, so source IP restriction
            // is not practical. Authentication is handled by keypairs.
            sourceIps: ["0.0.0.0/0", "::/0"],
            description: "WireGuard app-publish tunnel (peer authenticates by keypair)",
          },
        ],
      },
      { ...providerOpts },
    );

    // A Primary IP is a standalone resource, so it survives server replacement
    // (Ignition changes always force one — see replaceOnChanges below) instead
    // of forcing a DNS record update on every redeploy.
    const primaryIp = new hcloud.PrimaryIp(
      "edge-vps-ip",
      {
        type: "ipv4",
        autoDelete: false,
        location: config.require("serverLocation"),
      },
      { ...providerOpts },
    );

    const server = new hcloud.Server(
      "edge-vps",
      {
        serverType: config.require("serverType"),
        image: getSnapshotId(hcloudToken),
        location: config.require("serverLocation"),
        userData: ignitionConfig,
        firewallIds: [firewall.id.apply((id) => Number(id))],
        publicNets: [{ ipv4: primaryIp.id.apply((id) => Number(id)) }],
      },
      {
        ...providerOpts,
        replaceOnChanges: ["userData"],
        deleteBeforeReplace: true,
      },
    );

    // ---------------------------------------------------------------------------
    // DNS
    // ---------------------------------------------------------------------------

    const cloudflareProvider = new cloudflare.Provider(
      "cloudflare",
      { apiToken: cloudflareApiToken },
      { parent: this },
    );

    const cloudflareZone = cloudflare.getZoneOutput(
      { filter: { name: DOMAIN } },
      { provider: cloudflareProvider, parent: this },
    );

    new cloudflare.DnsRecord(
      "netbird-dns",
      {
        zoneId: cloudflareZone.id,
        name: "netbird",
        type: "A",
        content: primaryIp.ipAddress,
        proxied: false,
        ttl: 60,
      },
      {
        provider: cloudflareProvider,
        parent: this,
      },
    );

    new cloudflare.DnsRecord(
      "netbird-dns-v6",
      {
        zoneId: cloudflareZone.id,
        name: "netbird",
        type: "AAAA",
        content: server.ipv6Address,
        proxied: false,
        ttl: 60,
      },
      {
        provider: cloudflareProvider,
        parent: this,
      },
    );

    // ---------------------------------------------------------------------------
    // Outputs
    // ---------------------------------------------------------------------------

    this.ipv4Address = server.ipv4Address;
    this.ipv6Address = server.ipv6Address;
    this.vpsWgPublicKey = pulumi.unsecret(
      vpsKeys.stdout.apply((s) => s.split("|")[1]),
    );
    this.homeWgPrivateKey = pulumi.secret(
      homeKeys.stdout.apply((s) => s.split("|")[0]),
    );
    this.homeWgPublicKey = pulumi.unsecret(
      homeKeys.stdout.apply((s) => s.split("|")[1]),
    );
    this.wgPresharedKey = pulumi.secret(presharedKey.stdout);
    this.relayAuthSecret = pulumi.secret(relaySecret.result);
    this.relayAddress = pulumi.interpolate`rels://netbird.${DOMAIN}:${relayPort}`;
    this.stunAddress = pulumi.interpolate`stun:netbird.${DOMAIN}:3478`;
  }
}
