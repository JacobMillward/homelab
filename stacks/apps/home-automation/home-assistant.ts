import * as fs from "fs";
import * as path from "path";
import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import {
  dockerImage, POD_CIDR, REPLICAS, serviceNameAnnotation, ciliumPolicyArgs, fromTraefik,
} from "homelab-lib";
import { DnsRegistrar } from "../dns";

const PORT = 8123;
const PRIVATE_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"];

const CONFIGURATION = `default_config:

recorder:
  db_url: !env_var HA_DB_URL

automation: !include automations.yaml
script: !include scripts.yaml
scene: !include scenes.yaml
`;

interface HomeAssistantArgs {
  namespace: k8s.core.v1.Namespace;
  parent: pulumi.Resource;
  storageClassName: pulumi.Output<string>;
  dbStorageClassName: pulumi.Output<string>;
  dns: DnsRegistrar;
  host: string;
}

export function deployHomeAssistant(args: HomeAssistantArgs) {
  const { namespace: ns, parent, storageClassName, dbStorageClassName, dns, host } = args;
  const childOpts = { parent };
  const labels = { app: "home-assistant" };
  const metadata = { namespace: ns.metadata.name };

  new k8s.apiextensions.CustomResource(
    "home-assistant-policy",
    ciliumPolicyArgs(ns.metadata.name, {
      name: "home-assistant",
      selector: { matchLabels: labels },
      ingressFrom: [fromTraefik(PORT)],
      egressTo: [
        { pods: { app: "mosquitto" }, ports: [{ port: 1883 }] },
        { pods: { "cnpg.io/cluster": "ha-pg" }, ports: [{ port: 5432 }] },
        { namespace: "nut", pods: { app: "nut" }, ports: [{ port: 3493 }] },
      ],
      egressCidrs: [
        { cidr: "0.0.0.0/0", except: PRIVATE_RANGES, ports: [{ port: 443 }] },
        // The NAS's UPS server.
        { cidr: "192.168.0.40/32", ports: [{ port: 3493 }] },
      ],
    }),
    childOpts,
  );

  const cluster = new k8s.apiextensions.CustomResource(
    "ha-pg",
    {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Cluster",
      metadata: { name: "ha-pg", ...metadata },
      spec: {
        instances: REPLICAS,
        imageName: dockerImage("haPostgres"),
        // With one instance a node drain would otherwise be blocked.
        ...(REPLICAS === 1 && { nodeMaintenanceWindow: { inProgress: true, reusePVC: true } }),
        storage: { size: "5Gi", storageClass: dbStorageClassName },
        bootstrap: { initdb: { database: "homeassistant", owner: "homeassistant" } },
      },
    },
    childOpts,
  );

  const config = new k8s.core.v1.ConfigMap(
    "home-assistant-config",
    {
      metadata,
      data: {
        "configuration.yaml": CONFIGURATION,
        "init.py": fs.readFileSync(path.join(__dirname, "home-assistant-init.py"), "utf8"),
      },
    },
    childOpts,
  );

  const data = new k8s.core.v1.PersistentVolumeClaim(
    "home-assistant-data",
    {
      metadata,
      spec: {
        accessModes: ["ReadWriteOnce"],
        storageClassName,
        resources: { requests: { storage: "5Gi" } },
      },
    },
    childOpts,
  );

  const probe = { httpGet: { path: "/manifest.json", port: "http" } };

  new k8s.apps.v1.Deployment(
    "home-assistant",
    {
      metadata,
      spec: {
        replicas: 1,
        strategy: { type: "Recreate" },
        selector: { matchLabels: labels },
        template: {
          metadata: { labels, annotations: serviceNameAnnotation("home-assistant") },
          spec: {
            automountServiceAccountToken: false,
            initContainers: [
              {
                name: "prepare-config",
                image: dockerImage("homeAssistant"),
                command: ["python3", "/prepare/init.py"],
                env: [{ name: "POD_CIDR", value: POD_CIDR }],
                volumeMounts: [
                  { name: "data", mountPath: "/config" },
                  { name: "config", mountPath: "/prepare", readOnly: true },
                ],
              },
              {
                // The recorder stops retrying after about 30 seconds and HA carries on without history.
                name: "wait-for-db",
                image: dockerImage("haPostgres"),
                command: ["sh", "-c", "until pg_isready -h ha-pg-rw -p 5432; do sleep 2; done"],
              },
            ],
            containers: [
              {
                name: "home-assistant",
                image: dockerImage("homeAssistant"),
                ports: [{ name: "http", containerPort: PORT }],
                env: [
                  {
                    name: "HA_DB_URL",
                    valueFrom: { secretKeyRef: { name: pulumi.interpolate`${cluster.metadata.name}-app`, key: "uri" } },
                  },
                ],
                startupProbe: { ...probe, periodSeconds: 10, failureThreshold: 60 },
                readinessProbe: { ...probe, periodSeconds: 10 },
                livenessProbe: { ...probe, periodSeconds: 30, failureThreshold: 5 },
                resources: { requests: { cpu: "100m", memory: "512Mi" }, limits: { memory: "2Gi" } },
                volumeMounts: [
                  { name: "data", mountPath: "/config" },
                  { name: "config", mountPath: "/config/configuration.yaml", subPath: "configuration.yaml", readOnly: true },
                ],
              },
            ],
            volumes: [
              { name: "data", persistentVolumeClaim: { claimName: data.metadata.name } },
              { name: "config", configMap: { name: config.metadata.name } },
            ],
          },
        },
      },
    },
    childOpts,
  );

  const svc = new k8s.core.v1.Service(
    "home-assistant",
    { metadata: { ...metadata, name: "home-assistant" }, spec: { selector: labels, ports: [{ name: "http", port: PORT, targetPort: PORT }] } },
    childOpts,
  );

  dns.expose("ha", {
    host,
    namespace: ns.metadata.name,
    serviceName: svc.metadata.name,
    servicePort: PORT,
    parent,
    auth: false,
    androidCompat: true,
  });
}
