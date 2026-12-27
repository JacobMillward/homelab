import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import * as random from "@pulumi/random";
import * as tls from "@pulumi/tls";
import * as command from "@pulumi/command";
import { dockerImage, ciliumPolicyArgs, fromTraefik, DNS_EGRESS, EXPOSURE_LABEL } from "homelab-lib";
import { PlatformCtx } from "../context";
import { PublicDnsSpec, createPublicDnsRecord } from "../traefik";
import { buildAutheliaConfig } from "./config";
import { OidcClientSpec } from "./oidc-client";

export { createOidcClient } from "./oidc-client";
export { ID_TOKEN_PROFILE_POLICY } from "./config";
export type { OidcClientSpec } from "./oidc-client";

export interface AutheliaArgs {
  domain: string;
  storageClassName: pulumi.Input<string>;
  oidcClients: OidcClientSpec[];
  publicDns: PublicDnsSpec;
}

export class Authelia extends pulumi.ComponentResource {
  readonly namespace: k8s.core.v1.Namespace;
  readonly serviceName: pulumi.Output<string>;

  constructor(ctx: PlatformCtx, args: AutheliaArgs) {
    super("platform:Authelia", "authelia", {}, {
      providers: { kubernetes: ctx.k8sProvider },
    });
    const childOpts = { parent: this };

    createPublicDnsRecord(this, "auth", args.publicDns);

    this.namespace = new k8s.core.v1.Namespace(
      "authelia",
      { metadata: { name: "authelia", labels: { [EXPOSURE_LABEL]: "public-facing" } } },
      childOpts,
    );
    new k8s.apiextensions.CustomResource(
      "authelia-policy",
      ciliumPolicyArgs(this.namespace.metadata.name, {
        name: "default",
        ingressFrom: [fromTraefik(9091), { namespace: "otel-agent", ports: [{ port: 9959 }] }],
        egressTo: [DNS_EGRESS],
      }),
      childOpts,
    );

    const jwtSecret = new random.RandomPassword(
      "authelia-jwt",
      { length: 64, special: false },
      childOpts,
    );
    const sessionSecret = new random.RandomPassword(
      "authelia-session",
      { length: 64, special: false },
      childOpts,
    );
    const storageEncryptionKey = new random.RandomPassword(
      "authelia-storage-key",
      { length: 64, special: false },
      childOpts,
    );
    const oidcHmacSecret = new random.RandomPassword(
      "authelia-oidc-hmac",
      { length: 64, special: false },
      childOpts,
    );
    const oidcIssuerKey = new tls.PrivateKey(
      "authelia-oidc-issuer-key",
      { algorithm: "RSA", rsaBits: 4096 },
      childOpts,
    );

    const adminPasswordHash = new random.RandomPassword(
      "authelia-admin-password",
      { length: 24, special: true },
      childOpts,
    );
    const hashCmd = new command.local.Command(
      "authelia-hash-password",
      {
        create: `node -e "require('@node-rs/argon2').hash(process.env.AUTHELIA_ADMIN_PASSWORD).then(h => process.stdout.write(h))"`,
        environment: { AUTHELIA_ADMIN_PASSWORD: adminPasswordHash.result },
      },
      { ...childOpts, additionalSecretOutputs: ["stdout"] },
    );
    const passwordHash = hashCmd.stdout;

    const usersDb = pulumi.interpolate`
users:
  jacob:
    displayname: "Jacob"
    password: "${passwordHash}"
    email: "jacob@${args.domain}"
    groups:
      - "admins"
`;

    const config = buildAutheliaConfig({
      domain: args.domain,
      jwtSecret: jwtSecret.result,
      sessionSecret: sessionSecret.result,
      storageEncryptionKey: storageEncryptionKey.result,
      oidcHmacSecret: oidcHmacSecret.result,
      oidcIssuerPrivateKey: oidcIssuerKey.privateKeyPem,
      oidcClients: args.oidcClients,
    });

    const configSecret = new k8s.core.v1.Secret(
      "authelia-config",
      {
        metadata: { namespace: this.namespace.metadata.name },
        stringData: {
          "configuration.yml": config,
          "users_database.yml": usersDb,
        },
      },
      childOpts,
    );

    const pvc = new k8s.core.v1.PersistentVolumeClaim(
      "authelia-data",
      {
        metadata: { namespace: this.namespace.metadata.name },
        spec: {
          accessModes: ["ReadWriteOnce"],
          storageClassName: args.storageClassName,
          resources: { requests: { storage: "256Mi" } },
        },
      },
      childOpts,
    );

    const labels = { app: "authelia" };
    new k8s.apps.v1.Deployment(
      "authelia",
      {
        metadata: { namespace: this.namespace.metadata.name },
        spec: {
          replicas: 1,
          strategy: { type: "Recreate" },
          progressDeadlineSeconds: 120,
          selector: { matchLabels: labels },
          template: {
            metadata: { labels },
            spec: {
              containers: [
                {
                  name: "authelia",
                  image: dockerImage("authelia"),
                  ports: [{ name: "http", containerPort: 9091 }],
                  volumeMounts: [
                    {
                      name: "config",
                      mountPath: "/config/configuration.yml",
                      subPath: "configuration.yml",
                    },
                    {
                      name: "config",
                      mountPath: "/config/users_database.yml",
                      subPath: "users_database.yml",
                    },
                    {
                      name: "data",
                      mountPath: "/data",
                    },
                  ],
                  livenessProbe: {
                    httpGet: { path: "/api/health", port: "http" },
                    initialDelaySeconds: 10,
                  },
                  readinessProbe: {
                    httpGet: { path: "/api/health", port: "http" },
                    initialDelaySeconds: 5,
                    periodSeconds: 5,
                    failureThreshold: 3,
                  },
                },
              ],
              volumes: [
                { name: "config", secret: { secretName: configSecret.metadata.name } },
                { name: "data", persistentVolumeClaim: { claimName: pvc.metadata.name } },
              ],
            },
          },
        },
      },
      childOpts,
    );

    const svc = new k8s.core.v1.Service(
      "authelia",
      {
        metadata: { name: "idp-authelia", namespace: this.namespace.metadata.name },
        spec: { selector: labels, ports: [{ name: "http", port: 80, targetPort: 9091 }] },
      },
      childOpts,
    );
    this.serviceName = svc.metadata.name;
  }
}
