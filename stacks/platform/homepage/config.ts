export interface Card {
  name: string;
  href?: string;
  icon: string;
  weight?: number;
  description?: string;
  namespace?: string;
  app?: string;
  podSelector?: string;
}

export type Tile = Card & { group: string };
export type Widget = Card & { config: Record<string, string> };

export interface HomepageConfigArgs {
  groups: string[];
  statics: Tile[];
  widgets: Widget[];
  longhornUrl: string;
  unifi?: { url: string; key: string };
  css: string;
}

const HEALTH_GROUP = "Services";
const UNHEADED = "Other";

// JSON is valid YAML, so no YAML library is needed.
const json = (v: unknown) => JSON.stringify(v, null, 2);
const entry = ({ name, ...rest }: Card) => ({ [name]: rest });

export function buildHomepageConfig(a: HomepageConfigArgs): Record<string, string> {
  const layout = Object.fromEntries([
    ...a.groups.map((g) => [g, { tab: "Apps", ...(g === UNHEADED && { header: false }) }]),
    [HEALTH_GROUP, { tab: "Health", header: false, style: "row", columns: 3 }],
  ]);

  const settings = {
    title: "home",
    theme: "dark",
    color: "slate",
    headerStyle: "clean",
    statusStyle: "dot",
    favicon: "/icons/app.svg",
    disableUpdateCheck: true,
    hideVersion: true,
    quicklaunch: { hideInternetSearch: true, showSearchSuggestions: false },
    providers: { longhorn: { url: a.longhornUrl } },
    layout,
  };

  const statics = a.groups
    .map((g) => ({ [g]: a.statics.filter((s) => s.group === g).map(({ group, ...card }) => entry(card)) }))
    .filter((g) => Object.values(g)[0].length);
  const services = [
    ...statics,
    { [HEALTH_GROUP]: a.widgets.map(({ config, ...card }) => ({ [card.name]: { ...Object.values(entry(card))[0], widget: config } })) },
  ];

  const usage = { show: true, cpu: true, memory: true, showLabel: true };
  const widgets = [
    { kubernetes: { cluster: { ...usage, label: "cluster" }, nodes: usage } },
    { longhorn: { total: true, nodes: false } },
    ...(a.unifi ? [{ unifi_console: a.unifi }] : []),
  ];

  // Homepage copies in any file it finds missing, which fails on a read-only mount.
  return {
    "settings.yaml": json(settings),
    "services.yaml": json(services),
    "widgets.yaml": json(widgets),
    "kubernetes.yaml": json({ mode: "cluster", traefik: true, ingress: false }),
    "bookmarks.yaml": json([]),
    "docker.yaml": json({}),
    "proxmox.yaml": json({}),
    "custom.css": a.css,
    "custom.js": "",
  };
}
