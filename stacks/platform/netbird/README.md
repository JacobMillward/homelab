# NetBird Stack

Self-hosted [NetBird](https://netbird.io) zero-trust networking. The server,
dashboard, relay, STUN and routing peer run in the cluster.

## Architecture

The [network diagram](../../../README.md#network) in the root README shows how
public and mesh traffic reach the cluster.

### Traffic flows

**The NetBird API and signal** are served on `netbird.millward-yuan.net` by
IngressRoutes on the `websecure` and `direct` entry points: h2c for the signal and management
gRPC paths, plain HTTP for `/api`, `/oauth2`, `/relay`, and `/ws-proxy/`.

**Relay and STUN** are the server's built-in ones. The relay is served over
`/relay` on :443 like the rest of the API. STUN has its own LoadBalancer
(`netbirdStunIp`, UDP :3478) with a Local traffic policy, so the server sees
each client's real source address, and the gateway forwards UDP 3478 to it.

**Mesh-only services** live under `*.internal.millward-yuan.net`. A NetBird DNS
zone resolves those names to the `traefik-internal` ClusterIP, which targets
the `mesh` entry point. It is only
reachable through the `netbird-router` peer that advertises the cluster service
CIDR (10.96.0.0/12) with masquerading. There is no LAN or public path to them.
The NetBird dashboard sits here behind Authelia's forwardAuth middleware. The
image registry sits here too and uses its own htpasswd auth for pushes. A
`NameserverGroup` points peers at CoreDNS (10.96.0.10) for that domain, routed
the same way.

**Exit node.** The router also offers `0.0.0.0/0` to `admins`, off until a
client selects it (`netbird networks select homelab-exit`). Traffic leaves from
the node's address, so the gateway firewall blocks it from other VLANs.

**Pulumi access** uses the public API at `https://netbird.millward-yuan.net`.
Inside the house the gateway answers that name with Traefik's LAN IP.

### Authentication

Authelia is the identity provider. The stack registers it through
`netbird.IdentityProvider`, and the server's embedded Dex federates to it. The
server's own local email login is disabled (`localAuthDisabled: true`).

Dex stores Authelia's client ID and secret in its SQLite store and does not
reload them on a rotation. A `DeploymentPatch` carries a hash of those
credentials and restarts the pod when they change. The restart is a separate
resource because the identity provider depends on the Deployment already
running. A hash on the Deployment itself would close a dependency cycle.

The server pod carries a `hostAliases` entry mapping `auth.millward-yuan.net` to
Traefik's static LoadBalancer IP, so in-cluster OIDC calls do not leave the LAN.

### Deployment order

1. Server, dashboard, IngressRoutes, TLS certificate
2. NetBird API config via the Pulumi provider (IdP, groups, network, DNS zone, setup key)
3. Router peer, using the setup key from step 2
