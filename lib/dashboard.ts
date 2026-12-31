// No imports: the unit tests load this file directly.
export const DASHBOARD_GROUPS = ["Media", "Home", "Infrastructure", "Network", "Other"];
const UNPLACED_GROUP = "Other";

export interface DashboardEntry {
  name: string;
  group: string;
  weight: number;
  icon: string;
  description?: string;
  podSelector?: string;
}

export interface StaticEntry extends DashboardEntry {
  href?: string;
  namespace?: string;
  app?: string;
}

const icon = (name: string) => `/icons/${name}.svg`;

/** Keyed by IngressRoute name. */
export const DASHBOARD_ENTRIES: Record<string, DashboardEntry> = {
  music: { name: "Navidrome", group: "Media", weight: 10, icon: icon("navidrome"), description: "Music", podSelector: "app=navidrome" },
  z2m: { name: "Zigbee2MQTT", group: "Home", weight: 10, icon: icon("zigbee2mqtt"), description: "Devices", podSelector: "app.kubernetes.io/name=zigbee2mqtt" },
  joplin: { name: "Joplin", group: "Home", weight: 20, icon: icon("joplin"), description: "Notes sync", podSelector: "app=joplin-server" },
  forgejo: { name: "Forgejo", group: "Infrastructure", weight: 10, icon: icon("forgejo"), description: "Git and CI" },
  hyperdx: { name: "HyperDX", group: "Infrastructure", weight: 20, icon: icon("hyperdx"), description: "Logs and traces", podSelector: "app=clickstack" },
  ntfy: { name: "ntfy", group: "Infrastructure", weight: 30, icon: icon("ntfy"), description: "Alerts" },
  authelia: { name: "Authelia", group: "Infrastructure", weight: 40, icon: icon("authelia"), description: "Sign-in", podSelector: "app.kubernetes.io/name=authelia" },
  "netbird-dashboard": { name: "NetBird", group: "Network", weight: 20, icon: icon("netbird"), description: "Mesh" },
};

export function dashboardAnnotations(route: string, href: string, podSelector?: string): Record<string, string> {
  const e: DashboardEntry = DASHBOARD_ENTRIES[route] ?? { name: route, group: UNPLACED_GROUP, weight: 1000, icon: icon("app") };
  const fields = {
    enabled: "true",
    href,
    name: e.name,
    group: e.group,
    weight: String(e.weight),
    icon: e.icon,
    "pod-selector": e.podSelector ?? podSelector ?? `app=${route}`,
    ...(e.description && { description: e.description }),
  };
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [`gethomepage.dev/${k}`, v]));
}

/** Tiles with no IngressRoute of their own. */
export function staticEntries(domain: string, o: { unifi: boolean }): StaticEntry[] {
  const unifi: StaticEntry = { name: "UniFi", group: "Network", weight: 10, icon: icon("unifi"), description: "Gateway", href: `https://unifi.internal.${domain}` };
  return [
    ...(o.unifi ? [unifi] : []),
    { name: "Traefik", group: "Network", weight: 30, icon: icon("traefik"), description: "Ingress", namespace: "traefik", app: "traefik" },
    { name: "NAS", group: "Network", weight: 40, icon: icon("synology"), description: "Synology", href: `https://nas.internal.${domain}` },
  ];
}
