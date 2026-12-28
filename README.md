# Homelab

Configuration for my homelab. Cluster nodes run [Talos Linux](https://www.talos.dev/) and [Pulumi](https://www.pulumi.com/) (TypeScript) manages them.

## Structure

```
stacks/
  talos/       Cluster bootstrap and lifecycle (Talos and Kubernetes upgrades)
  vps/         Retired Hetzner edge VPS, kept only until it is destroyed
  platform/    Cluster services: storage, ingress, auth, NetBird, Forgejo, registry
  apps/        User applications
lib/           Shared constants, types and version pins
images/        Dockerfiles for self-built images
scripts/       Helpers for the Justfile and CI
.forgejo/      Forgejo Actions workflows: typecheck, image builds, Renovate
```

## Observability

ClickStack (HyperDX), OpenTelemetry collectors on the node, and ntfy for alerts. See [docs/observability.md](docs/observability.md).

## Network

```mermaid
graph TB
    subgraph Internet
        users["Browsers, git clients,<br/>NetBird peers"]
        dns["Cloudflare DNS<br/>public hostnames<br/>A (IPv4 only)"]
    end

    gw["Home gateway<br/>WAN forwards:<br/>TCP :443, UDP :3478"]

    subgraph K8s ["Talos cluster"]
        subgraph ingress ["Traefik"]
            traefik["direct entry point<br/>LB 192.168.100.23<br/>CrowdSec bouncer"]
            lan["websecure<br/>LB 192.168.100.20<br/>LAN clients"]
            internal["traefik-internal<br/>ClusterIP :443"]
        end

        stun["netbird-stun<br/>LB 192.168.100.21<br/>UDP :3478"]
        authelia["Authelia<br/>auth.millward-yuan.net"]
        forgejo["Forgejo<br/>git.millward-yuan.net"]
        nb_server["netbird-server<br/>netbird.millward-yuan.net<br/>management, signal, relay, STUN"]
        router["netbird-router<br/>advertises 10.96.0.0/12"]
        mesh_apps["Mesh-only apps<br/>*.internal.millward-yuan.net"]
    end

    %% Public path
    users -- "HTTPS" --> dns
    dns --> gw
    gw -- "TCP :443" --> traefik
    gw -- "UDP :3478" --> stun
    stun --> nb_server
    traefik --> authelia
    traefik --> forgejo
    traefik --> nb_server
    lan --> authelia
    lan --> forgejo

    %% Mesh path
    users -. "WireGuard mesh" .-> router
    router -- "cluster-internal" --> nb_server
    router -. "routes 10.96.0.0/12" .-> internal
    internal --> mesh_apps
```

**Public traffic** comes straight to the home IP. Cloudflare points each public hostname at it, and the gateway forwards TCP 443 to the `direct` Traefik entry point. That entry point has its own LoadBalancer with a Local traffic policy, so Traefik and CrowdSec see the real client address. The gateway answers the public names with LAN addresses inside the house. Only routes that list the `direct` entry point answer there; mesh-only routes never do.

**Forgejo** serves git over HTTPS only. SSH is disabled, so there is no SSH port, host key or SSH CrowdSec path.

**Mesh-only apps** live under `*.internal.millward-yuan.net` and are reachable only through NetBird. The [NetBird README](stacks/platform/netbird/README.md) covers the mesh DNS, relay and authentication setup.

## Prerequisites

- [Pulumi CLI](https://www.pulumi.com/docs/install/)
- [1Password CLI](https://developer.1password.com/docs/cli/) (`op`): `just pulumi` reads the stack passphrases and Garage credentials from it
- [just](https://github.com/casey/just)
- [pnpm](https://pnpm.io/)
- [talosctl](https://www.talos.dev/latest/talos-guides/install/talosctl/)
- [kubectl](https://kubernetes.io/docs/tasks/tools/)
- [buildah](https://buildah.io/): only when `just images` finds an image to build

## Getting started

Install dependencies and initialise the Pulumi stacks:

```bash
just install    # Install pnpm dependencies for all stacks
just init       # Initialise Pulumi stacks (run once)
```

## Justfile recipes

- `just up`: Deploy all stacks in order (talos, vps, platform, apps)
- `just up platform`: Deploy a single stack
- `just preview`: Preview changes across all stacks
- `just preview talos`: Preview a single stack
- `just destroy`: Destroy all stacks in reverse order
- `just pulumi talos <command>`: Run any Pulumi command against a stack
- `just kubeconfig`: Overwrite `~/.kube/config` with the cluster kubeconfig
- `just talosconfig`: Overwrite `~/.talos/config` with the cluster talosconfig
- `just images`: Build and push any `images/*` that the registry does not have yet
- `just define-image <key> <image:tag>`: Pin an image by digest in `lib/version-pins.json`
- `just regenerate-netbird-sdk`: Regenerate the NetBird Pulumi SDK after a version bump
- `just flatcar-versions`: Show the latest Flatcar release on each channel

`just up` runs `just images` first whenever it deploys platform. The registry is mesh-only, so this needs a NetBird connection. Without one, `just images` fails and `just up` carries on with a warning.

## Adding a node

1. Create a schematic YAML if new hardware: `stacks/talos/schematics/<name>.yaml`
2. Add an entry to `stacks/talos/Pulumi.homelab.yaml` under `nodes`
3. Boot the node from the Talos ISO
4. Run `just up talos`

## Upgrades

Talos and Kubernetes versions are configured in `stacks/talos/Pulumi.homelab.yaml`. Bumping the version and running `just up talos` will upgrade the cluster. The upgrade scripts short-circuit if the running version already matches the target, so re-runs are safe and fast.

## Dependency updates

Renovate runs daily from a Forgejo Actions workflow. Helm chart, image and Go module versions live in `lib/version-pins.json`, and Renovate manages them alongside the npm dependencies. It waits 14 days after a release before it proposes one. Patch and minor updates merge automatically for `stacks/platform`, `stacks/apps`, `images/` and the version pins. Updates under `stacks/talos` or `stacks/vps`, and every major update, wait for a manual merge.
