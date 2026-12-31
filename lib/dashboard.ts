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
  /** Homepage widget settings. Secrets are `{{HOMEPAGE_VAR_*}}` placeholders. */
  widget?: Record<string, string>;
}

export interface StaticEntry extends DashboardEntry {
  href?: string;
  namespace?: string;
  app?: string;
}

const icon = (name: string) => `/icons/${name}.svg`;

/** Keyed by IngressRoute name. */
export const DASHBOARD_ENTRIES: Record<string, DashboardEntry> = {
  music: { name: "Navidrome", group: "Media", weight: 10, icon: icon("navidrome"), description: "Music", podSelector: "app=navidrome",
    widget: {
      type: "navidrome",
      url: "http://navidrome.navidrome.svc.cluster.local:4533",
      user: "homepage",
      token: "{{HOMEPAGE_VAR_NAVIDROME_TOKEN}}",
      salt: "{{HOMEPAGE_VAR_NAVIDROME_SALT}}",
    } },
  ha: { name: "Home Assistant", group: "Home", weight: 5, icon: icon("home-assistant"), description: "Automation", podSelector: "app=home-assistant" },
  z2m: { name: "Zigbee2MQTT", group: "Home", weight: 10, icon: icon("zigbee2mqtt"), description: "Devices", podSelector: "app.kubernetes.io/name=zigbee2mqtt" },
  joplin: { name: "Joplin", group: "Home", weight: 20, icon: icon("joplin"), description: "Notes sync", podSelector: "app=joplin-server" },
  forgejo: { name: "Forgejo", group: "Infrastructure", weight: 10, icon: icon("forgejo"), description: "Git and CI",
    widget: { type: "gitea", url: "http://forgejo.forgejo.svc.cluster.local", key: "{{HOMEPAGE_VAR_FORGEJO_TOKEN}}", fields: '["pulls","issues"]' } },
  hyperdx: { name: "HyperDX", group: "Infrastructure", weight: 20, icon: icon("hyperdx"), description: "Logs and traces", podSelector: "app=clickstack" },
  ntfy: { name: "ntfy", group: "Infrastructure", weight: 30, icon: icon("ntfy"), description: "Alerts" },
  authelia: { name: "Authelia", group: "Infrastructure", weight: 40, icon: icon("authelia"), description: "Sign-in" },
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
    ...Object.fromEntries(Object.entries(e.widget ?? {}).map(([k, v]) => [`widget.${k}`, v])),
  };
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [`gethomepage.dev/${k}`, v]));
}

/** Tiles with no IngressRoute of their own. */
export function staticEntries(links: { nas: string; unifi?: string; health?: string }): StaticEntry[] {
  const unifi: StaticEntry = { name: "UniFi", group: "Network", weight: 10, icon: icon("unifi"), description: "Gateway", href: links.unifi };
  const health: StaticEntry = { name: "Health", group: "Infrastructure", weight: 50, icon: icon("hyperdx"), description: "Cluster dashboard", href: links.health };
  const crowdsec: StaticEntry = {
    name: "CrowdSec", group: "Network", weight: 50, icon: icon("crowdsec"), description: "Blocking", namespace: "crowdsec", app: "crowdsec", podSelector: "type=lapi",
    widget: { type: "crowdsec", url: "http://crowdsec-service.crowdsec.svc.cluster.local:8080", username: "homepage", password: "{{HOMEPAGE_VAR_CROWDSEC_PASSWORD}}", fields: '["bans"]' },
  };
  return [
    crowdsec,
    ...(links.health ? [health] : []),
    ...(links.unifi ? [unifi] : []),
    { name: "Traefik", group: "Network", weight: 30, icon: icon("traefik"), description: "Ingress", namespace: "traefik", app: "traefik" },
    { name: "NAS", group: "Network", weight: 40, icon: icon("synology"), description: "Synology", href: links.nas },
  ];
}
