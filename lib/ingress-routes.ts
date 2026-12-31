export interface ApiBypass {
  pathPrefix: string;
  middlewares: string[];
}

export interface RouteArgs<S = string> {
  host: string;
  serviceName: S;
  servicePort: number;
  authMiddleware?: string;
  apiBypass?: ApiBypass;
}

const UI_PRIORITY = 1;
const BYPASS_PRIORITY = 100;

// Priority is explicit so the bypass never depends on Traefik's rule-length ordering.
export function ingressRoutes<S>(a: RouteArgs<S>): object[] {
  const host = `Host(\`${a.host}\`)`;
  const services = [{ name: a.serviceName, port: a.servicePort }];
  const ui = { match: host, kind: "Rule", services, middlewares: a.authMiddleware ? [{ name: a.authMiddleware }] : [] };
  if (!a.apiBypass) return [ui];

  const p = a.apiBypass.pathPrefix;
  if (p.length < 3 || !p.startsWith("/") || !p.endsWith("/") || p.split("/").includes("..")) {
    throw new Error(`pathPrefix must start and end with "/" and hold no "..": ${p}`);
  }
  return [
    { ...ui, priority: UI_PRIORITY },
    {
      match: `${host} && PathPrefix(\`${p}\`)`,
      kind: "Rule",
      priority: BYPASS_PRIORITY,
      services,
      middlewares: a.apiBypass.middlewares.map((name) => ({ name })),
    },
  ];
}
