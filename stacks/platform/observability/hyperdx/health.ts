// No imports: the unit tests load this file directly.
const GAUGE = "default.otel_metrics_gauge";
const SUM = "default.otel_metrics_sum";
const RECENT = "TimeUnix > now() - INTERVAL 5 MINUTE";
const RANGE = "$__timeFilter(TimeUnix)";
const POD = "concat(ResourceAttributes['k8s.namespace.name'], '/', ResourceAttributes['k8s.pod.name'])";

export interface Tile {
  id: string;
  name: string;
  display: "number" | "line" | "table";
  x: number;
  y: number;
  w: number;
  h: number;
  sql: string;
}

export interface DashboardDef {
  name: string;
  tiles: Tile[];
}

const headline = (i: number, id: string, name: string, sql: string): Tile => ({ id, name, display: "number", x: i * 4, y: 0, w: 4, h: 4, sql });
const half = (i: number, id: string, name: string, display: Tile["display"], sql: string): Tile => ({
  id, name, display, x: (i % 2) * 12, y: 4 + Math.floor(i / 2) * 8, w: 12, h: 8, sql,
});

const restarts = `SELECT ${POD} AS pod, ResourceAttributes['k8s.container.name'] AS container, max(Value) - min(Value) AS restarts
FROM ${GAUGE}
WHERE MetricName = 'k8s.container.restarts' AND ${RANGE}
GROUP BY pod, container`;

const nodeSeries = (metric: string, value: string) => `SELECT $__timeInterval(TimeUnix) AS ts, ResourceAttributes['k8s.node.name'] AS node, ${value} AS value
FROM ${GAUGE}
WHERE MetricName = '${metric}' AND ${RANGE}
GROUP BY ts, node
ORDER BY ts`;

export const HEALTH_DASHBOARD: DashboardDef = {
  name: "Homelab health",
  tiles: [
    // Finished job pods stay unready for ever, so they are left out.
    headline(0, "not-ready", "Containers not ready", `SELECT countIf(ready = 0) FROM (
  SELECT ResourceAttributes['k8s.pod.name'] AS pod, ResourceAttributes['k8s.container.name'] AS container, argMax(Value, TimeUnix) AS ready
  FROM ${GAUGE}
  WHERE MetricName = 'k8s.container.ready' AND ${RECENT}
    AND pod NOT IN (SELECT ResourceAttributes['k8s.pod.name'] FROM ${GAUGE} WHERE MetricName = 'k8s.pod.phase' AND Value >= 3 AND ${RECENT})
  GROUP BY pod, container
)`),
    headline(1, "restart-count", "Restarts in range", `SELECT sum(restarts) FROM (\n${restarts}\n)`),
    headline(2, "volumes", "Unhealthy volumes", `SELECT uniqExactIf(Attributes['volume'], Attributes['state'] IN ('degraded', 'faulted') AND Value = 1)
FROM ${GAUGE}
WHERE MetricName = 'longhorn_volume_robustness' AND ${RECENT}`),
    // Zero means the volume is not backed up at all.
    headline(3, "backup-age", "Oldest volume backup (hours)", `SELECT round((toUnixTimestamp(now()) - min(last)) / 3600) FROM (
  SELECT Attributes['volume'] AS volume, argMax(Value, TimeUnix) AS last
  FROM ${GAUGE}
  WHERE MetricName = 'longhorn_volume_last_backup_at' AND ${RECENT}
  GROUP BY volume
) WHERE last > 0`),
    headline(4, "cert-days", "Days to next certificate expiry", `SELECT floor((min(Value) - toUnixTimestamp(now())) / 86400)
FROM ${GAUGE}
WHERE MetricName = 'certmanager_certificate_expiration_timestamp_seconds' AND ${RECENT}`),
    headline(5, "disk", "Node disk used (%)", `SELECT round(100 * argMaxIf(Value, TimeUnix, MetricName = 'k8s.node.filesystem.usage')
  / argMaxIf(Value, TimeUnix, MetricName = 'k8s.node.filesystem.capacity'), 1)
FROM ${GAUGE}
WHERE MetricName IN ('k8s.node.filesystem.usage', 'k8s.node.filesystem.capacity') AND ${RECENT}`),
    half(0, "cpu", "Node CPU (cores)", "line", nodeSeries("k8s.node.cpu.usage", "avg(Value)")),
    half(1, "memory", "Node memory (GiB)", "line", nodeSeries("k8s.node.memory.working_set", "avg(Value) / 1073741824")),
    half(2, "restarts", "Restarts by container", "table", `SELECT * FROM (\n${restarts}\n) WHERE restarts > 0 ORDER BY restarts DESC`),
    half(3, "errors", "Server errors by service", "line", `SELECT ts, service, sum(d) AS errors FROM (
  SELECT $__timeInterval(TimeUnix) AS ts, Attributes['service'] AS service, max(Value) - min(Value) AS d
  FROM ${SUM}
  WHERE MetricName = 'traefik_service_requests_total' AND startsWith(Attributes['code'], '5') AND ${RANGE}
  GROUP BY ts, service, Attributes, ResourceAttributes['k8s.pod.name']
)
GROUP BY ts, service
ORDER BY ts`),
    half(4, "certificates", "Certificates", "table", `SELECT concat(Attributes['namespace'], '/', Attributes['name']) AS certificate,
  floor((argMax(Value, TimeUnix) - toUnixTimestamp(now())) / 86400) AS days_left
FROM ${GAUGE}
WHERE MetricName = 'certmanager_certificate_expiration_timestamp_seconds' AND ${RECENT}
GROUP BY certificate
ORDER BY days_left`),
    half(5, "volume-use", "Volumes", "table", `SELECT concat(Attributes['pvc_namespace'], '/', Attributes['pvc']) AS volume,
  round(argMaxIf(Value, TimeUnix, MetricName = 'longhorn_volume_actual_size_bytes') / 1073741824, 2) AS used_gib,
  round(argMaxIf(Value, TimeUnix, MetricName = 'longhorn_volume_capacity_bytes') / 1073741824, 2) AS size_gib
FROM ${GAUGE}
WHERE MetricName IN ('longhorn_volume_actual_size_bytes', 'longhorn_volume_capacity_bytes') AND ${RECENT}
GROUP BY volume
ORDER BY used_gib DESC`),
  ],
};

export function buildDashboardBody(def: DashboardDef, connectionId: string) {
  return {
    name: def.name,
    tags: ["homelab"],
    tiles: def.tiles.map(({ display, sql, ...tile }) => ({
      ...tile,
      config: { configType: "sql", displayType: display, connectionId, sqlTemplate: sql },
    })),
  };
}
