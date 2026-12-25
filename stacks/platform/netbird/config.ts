import * as pulumi from "@pulumi/pulumi";
import * as netbird from "@pulumi/netbird";
import { DOMAIN } from "homelab-lib";

export function configureNetbird(
  provider: netbird.Provider,
  dependsOn: pulumi.Resource[],
  oidc: { clientId: pulumi.Input<string>; clientSecret: pulumi.Input<string> },
  internalTraefikIp: pulumi.Input<string>,
  adminPeerName: string,
) {
  const opts = { provider, dependsOn };

  const identityProvider = new netbird.IdentityProvider(
    "authelia",
    {
      name: "Authelia",
      type: "oidc",
      issuer: `https://auth.${DOMAIN}`,
      clientId: oidc.clientId,
      clientSecret: oidc.clientSecret,
    },
    opts,
  );

  // Look up the built-in "All" group.
  // dependsOn ensures this waits for the server and its IngressRoute to
  // be deployed before making API calls.
  const allGroup = netbird.getGroupOutput({ name: "All" }, opts);

  // Group for the k8s routing peer
  const routerGroup = new netbird.Group(
    "k8s-routers",
    { name: "k8s-routers" },
    opts,
  );

  // Setup key for the routing peer, auto-assigns to k8s-routers group
  const setupKey = new netbird.SetupKey(
    "k8s-router-setup-key",
    {
      name: "k8s-router",
      type: "reusable",
      autoGroups: [routerGroup.id],
      expirySeconds: 365 * 24 * 60 * 60,
      usageLimit: 0,
    },
    opts,
  );

  // Network representing the cluster service CIDR
  const k8sNetwork = new netbird.Network(
    "k8s-services",
    {
      name: "k8s-services",
      description: "Kubernetes cluster services (10.96.0.0/12)",
    },
    opts,
  );

  // Destination groups come from the resources placed in them, so peers in
  // "All" reach only what a policy below names.
  const adminPeer = netbird.getPeerOutput({ name: adminPeerName }, opts);
  const admins = new netbird.Group(
    "admins",
    { name: "admins", peers: [adminPeer.apply((p) => p.id)] },
    opts,
  );
  const serviceNetwork = new netbird.Group("service-network", { name: "service-network" }, opts);
  const internalTraefik = new netbird.Group("internal-traefik", { name: "internal-traefik" }, opts);
  const clusterDns = new netbird.Group("cluster-dns", { name: "cluster-dns" }, opts);

  const resource = (
    name: string,
    address: pulumi.Input<string>,
    description: string,
    group: netbird.Group,
  ) =>
    new netbird.NetworkResource(
      name,
      {
        name,
        networkId: k8sNetwork.id,
        address,
        description,
        groups: [group.id],
        enabled: true,
      },
      opts,
    );

  resource("k8s-service-cidr", "10.96.0.0/12", "Kubernetes service CIDR", serviceNetwork);
  resource(
    "internal-traefik",
    pulumi.interpolate`${internalTraefikIp}/32`,
    "Internal Traefik ClusterIP",
    internalTraefik,
  );
  resource("cluster-dns", "10.96.0.10/32", "CoreDNS ClusterIP", clusterDns);

  const allow = (
    name: string,
    sources: pulumi.Input<string>,
    destinations: netbird.Group,
    rules: { protocol: string; ports?: string[] }[],
  ) =>
    new netbird.Policy(
      name,
      {
        name,
        enabled: true,
        rules: rules.map((r) => ({
          name: `${name}-${r.protocol}`,
          action: "accept",
          bidirectional: false,
          enabled: true,
          protocol: r.protocol,
          ports: r.ports,
          sources: [sources],
          destinations: [destinations.id],
        })),
      },
      opts,
    );

  allow("admins-to-service-network", admins.id, serviceNetwork, [{ protocol: "all" }]);
  allow("all-to-internal-traefik", allGroup.apply((g) => g.id), internalTraefik, [{ protocol: "tcp", ports: ["443"] }]);
  allow("all-to-cluster-dns-udp", allGroup.apply((g) => g.id), clusterDns, [{ protocol: "udp", ports: ["53"] }]);
  allow("all-to-cluster-dns-tcp", allGroup.apply((g) => g.id), clusterDns, [{ protocol: "tcp", ports: ["53"] }]);

  // Route traffic through the k8s-router peer group
  new netbird.NetworkRouter(
    "k8s-router",
    {
      networkId: k8sNetwork.id,
      peerGroups: [routerGroup.id],
      masquerade: true,
      metric: 9999,
      enabled: true,
    },
    opts,
  );

  // DNS zone for internal-only app subdomains (*.internal.${DOMAIN})
  const zone = new netbird.DnsZone(
    "internal-zone",
    {
      name: `internal.${DOMAIN}`,
      domain: `internal.${DOMAIN}`,
      enabled: true,
      enableSearchDomain: false,
      distributionGroups: [allGroup.apply((g) => g.id)],
    },
    opts,
  );

  // Tell peers to resolve internal.${DOMAIN} via CoreDNS (reachable
  // through the k8s-router peer that advertises 10.96.0.0/12)
  new netbird.NameserverGroup(
    "k8s-dns",
    {
      name: "k8s-dns",
      domains: [`internal.${DOMAIN}`],
      primary: false,
      nameservers: [{ ip: "10.96.0.10", nsType: "udp", port: 53 }],
      groups: [allGroup.apply((g) => g.id)],
      enabled: true,
      searchDomainsEnabled: false,
    },
    opts,
  );

  return { setupKey: setupKey.key, dnsZoneId: zone.id, identityProvider };
}
