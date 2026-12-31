import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as random from "@pulumi/random";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  dockerImage, entryPointsFor, serviceNameAnnotation, staticEntries, DASHBOARD_ENTRIES, DASHBOARD_GROUPS,
} from "homelab-lib";
import { PlatformCtx } from "../context";
import { ForwardAuthSpec } from "../traefik";
import { ForgejoAccessToken, ForgejoClientArgs } from "../forgejo/api-client";
import { ALERTS_TOPIC } from "../ntfy";
import { buildHomepageConfig, Widget } from "./config";

const PORT = 3000;
const UID = 1000;

export interface HomepageArgs {
  domain: string;
  namespace: k8s.core.v1.Namespace;
  forwardAuthSpec: ForwardAuthSpec;
  forgejoClient: ForgejoClientArgs;
  ntfyToken: pulumi.Input<string>;
  crowdsecPassword: pulumi.Input<string>;
  navidromePassword?: pulumi.Output<string>;
  unifi?: { url: string; apiKey?: pulumi.Output<string> };
}

export class Homepage extends pulumi.ComponentResource {
  constructor(ctx: PlatformCtx, args: HomepageArgs) {
    super("platform:Homepage", "homepage", {}, { providers: { kubernetes: ctx.k8sProvider } });
    const childOpts = { parent: this };
    const ns = args.namespace.metadata.name;
    const host = `home.internal.${args.domain}`;

    const forgejoToken = new ForgejoAccessToken(
      "homepage-forgejo-token",
      {
        client: args.forgejoClient,
        username: "jacob",
        tokenName: "homepage",
        scopes: ["read:notification", "read:repository", "read:issue"],
      },
      childOpts,
    );

    const env: Record<string, pulumi.Input<string>> = {
      HOMEPAGE_VAR_FORGEJO_TOKEN: forgejoToken.token,
      HOMEPAGE_VAR_NTFY_TOKEN: args.ntfyToken,
      HOMEPAGE_VAR_CROWDSEC_PASSWORD: args.crowdsecPassword,
    };
    const card = (route: string, href: string) => {
      const { name, icon } = DASHBOARD_ENTRIES[route];
      return { name, icon, href };
    };
    const widgets: Widget[] = [
      {
        ...card("forgejo", `https://git.${args.domain}`),
        config: { type: "gitea", url: "http://forgejo.forgejo.svc.cluster.local", key: "{{HOMEPAGE_VAR_FORGEJO_TOKEN}}" },
      },
      {
        ...card("ntfy", `https://ntfy.${args.domain}`),
        config: { type: "ntfy", url: "http://ntfy.ntfy.svc.cluster.local", topic: ALERTS_TOPIC, key: "{{HOMEPAGE_VAR_NTFY_TOKEN}}" },
      },
      {
        name: "Traefik",
        icon: "/icons/traefik.svg",
        config: { type: "traefik", url: "http://traefik-api.traefik.svc.cluster.local:8447" },
      },
      {
        name: "CrowdSec",
        icon: "/icons/crowdsec.svg",
        config: { type: "crowdsec", url: "http://crowdsec-service.crowdsec.svc.cluster.local:8080", username: "homepage", password: "{{HOMEPAGE_VAR_CROWDSEC_PASSWORD}}" },
      },
    ];

    if (args.navidromePassword) {
      const salt = new random.RandomString("homepage-navidrome-salt", { length: 16, special: false }, childOpts).result;
      env.HOMEPAGE_VAR_NAVIDROME_SALT = salt;
      env.HOMEPAGE_VAR_NAVIDROME_TOKEN = pulumi.secret(
        pulumi.all([args.navidromePassword, salt]).apply(([p, s]) => crypto.createHash("md5").update(p + s).digest("hex")),
      );
      widgets.push({
        ...card("music", `https://music.${args.domain}`),
        config: {
          type: "navidrome",
          url: "http://navidrome.navidrome.svc.cluster.local:4533",
          user: "homepage",
          token: "{{HOMEPAGE_VAR_NAVIDROME_TOKEN}}",
          salt: "{{HOMEPAGE_VAR_NAVIDROME_SALT}}",
        },
      });
    }

    let unifiStrip: { url: string; key: string } | undefined;
    if (args.unifi?.apiKey) {
      env.HOMEPAGE_VAR_UNIFI_KEY = args.unifi.apiKey;
      unifiStrip = { url: args.unifi.url, key: "{{HOMEPAGE_VAR_UNIFI_KEY}}" };
      widgets.push({
        name: "UniFi",
        icon: "/icons/unifi.svg",
        href: `https://unifi.internal.${args.domain}`,
        config: { type: "unifi", ...unifiStrip },
      });
    }

    const files = buildHomepageConfig({
      groups: DASHBOARD_GROUPS,
      statics: staticEntries(args.domain, { unifi: !!args.unifi }),
      widgets,
      longhornUrl: "http://longhorn-frontend.longhorn-system.svc.cluster.local",
      unifi: unifiStrip,
      css: fs.readFileSync(path.join(__dirname, "custom.css"), "utf8"),
    });
    const iconDir = path.join(__dirname, "icons");
    const icons = Object.fromEntries(fs.readdirSync(iconDir).map((f) => [f, fs.readFileSync(path.join(iconDir, f), "utf8")]));

    const config = new k8s.core.v1.ConfigMap("homepage-config", { metadata: { namespace: ns }, data: files }, childOpts);
    const iconMap = new k8s.core.v1.ConfigMap("homepage-icons", { metadata: { namespace: ns }, data: icons }, childOpts);
    const secret = new k8s.core.v1.Secret("homepage-env", { metadata: { namespace: ns }, stringData: env }, childOpts);
    const hash = pulumi
      .all([pulumi.output(env)])
      .apply(([e]) => crypto.createHash("sha256").update(JSON.stringify([files, icons, e])).digest("hex"));

    const account = new k8s.core.v1.ServiceAccount("homepage", { metadata: { name: "homepage", namespace: ns } }, childOpts);
    const read = ["get", "list"];
    const role = new k8s.rbac.v1.ClusterRole(
      "homepage",
      {
        metadata: { name: "homepage" },
        rules: [
          { apiGroups: [""], resources: ["namespaces", "pods", "nodes"], verbs: read },
          { apiGroups: ["extensions", "networking.k8s.io"], resources: ["ingresses"], verbs: read },
          { apiGroups: ["traefik.io"], resources: ["ingressroutes"], verbs: read },
          { apiGroups: ["metrics.k8s.io"], resources: ["nodes", "pods"], verbs: read },
          // Homepage checks that a CRD exists before listing it.
          { apiGroups: ["apiextensions.k8s.io"], resources: ["customresourcedefinitions/status"], verbs: ["get"] },
        ],
      },
      childOpts,
    );
    new k8s.rbac.v1.ClusterRoleBinding(
      "homepage",
      {
        roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: role.metadata.name },
        subjects: [{ kind: "ServiceAccount", name: account.metadata.name, namespace: ns }],
      },
      childOpts,
    );

    const labels = { app: "homepage" };
    const probe = { httpGet: { path: "/api/healthcheck", port: "http" } };
    new k8s.apps.v1.Deployment(
      "homepage",
      {
        metadata: { namespace: ns },
        spec: {
          replicas: 1,
          selector: { matchLabels: labels },
          template: {
            metadata: { labels, annotations: { ...serviceNameAnnotation("homepage"), "homelab.internal/config-hash": hash } },
            spec: {
              serviceAccountName: account.metadata.name,
              securityContext: { runAsNonRoot: true, runAsUser: UID, runAsGroup: UID },
              containers: [{
                name: "homepage",
                image: dockerImage("homepage"),
                ports: [{ name: "http", containerPort: PORT }],
                envFrom: [{ secretRef: { name: secret.metadata.name } }],
                env: [
                  { name: "MY_POD_IP", valueFrom: { fieldRef: { fieldPath: "status.podIP" } } },
                  // The probes send the pod address as Host.
                  { name: "HOMEPAGE_ALLOWED_HOSTS", value: `${host},$(MY_POD_IP):${PORT}` },
                  { name: "LOG_TARGETS", value: "stdout" },
                ],
                readinessProbe: { ...probe, periodSeconds: 10 },
                livenessProbe: { ...probe, initialDelaySeconds: 20, periodSeconds: 30 },
                resources: { requests: { cpu: "20m", memory: "128Mi" }, limits: { memory: "512Mi" } },
                securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
                volumeMounts: [
                  { name: "config", mountPath: "/app/config", readOnly: true },
                  { name: "icons", mountPath: "/app/public/icons", readOnly: true },
                ],
              }],
              volumes: [
                { name: "config", configMap: { name: config.metadata.name } },
                { name: "icons", configMap: { name: iconMap.metadata.name } },
              ],
            },
          },
        },
      },
      childOpts,
    );

    const service = new k8s.core.v1.Service(
      "homepage",
      { metadata: { name: "homepage", namespace: ns }, spec: { selector: labels, ports: [{ name: "http", port: PORT, targetPort: PORT }] } },
      childOpts,
    );

    const authelia = new k8s.apiextensions.CustomResource(
      "homepage-authelia-middleware",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "Middleware",
        metadata: { name: "authelia", namespace: ns },
        spec: { forwardAuth: args.forwardAuthSpec },
      },
      childOpts,
    );
    new k8s.apiextensions.CustomResource(
      "homepage-route",
      {
        apiVersion: "traefik.io/v1alpha1",
        kind: "IngressRoute",
        metadata: { name: "homepage", namespace: ns },
        spec: {
          entryPoints: entryPointsFor("internal"),
          routes: [{
            match: `Host(\`${host}\`)`,
            kind: "Rule",
            services: [{ name: service.metadata.name, port: PORT }],
            middlewares: [{ name: "authelia" }],
          }],
          tls: {},
        },
      },
      { ...childOpts, dependsOn: [authelia] },
    );
  }
}
