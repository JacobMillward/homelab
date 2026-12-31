import * as pulumi from "@pulumi/pulumi";
import * as k8s from "@pulumi/kubernetes";
import { DOMAIN, HOME_AUTOMATION_NAMESPACE, ciliumPolicyArgs, fromTraefik } from "homelab-lib";
import { AppCtx } from "../app";
import { deployMosquitto } from "./mosquitto";
import { deployZigbee2mqtt } from "./zigbee2mqtt";
import { deployHomeAssistant } from "./home-assistant";

export class HomeAutomation extends pulumi.ComponentResource {
  readonly haMqttPassword: pulumi.Output<string>;

  constructor(ctx: AppCtx) {
    super(
      "apps:HomeAutomation",
      "home-automation",
      {},
      {
        providers: { kubernetes: ctx.provider },
      },
    );

    const ns = new k8s.core.v1.Namespace(
      "home-automation",
      {
        metadata: {
          name: HOME_AUTOMATION_NAMESPACE,
          labels: {
            "pod-security.kubernetes.io/enforce": "privileged",
            "pod-security.kubernetes.io/audit": "privileged",
            "pod-security.kubernetes.io/warn": "privileged",
          },
        },
      },
      { parent: this },
    );
    new k8s.apiextensions.CustomResource(
      "home-automation-policy",
      ciliumPolicyArgs(ns.metadata.name, {
        name: "default",
        // Home Assistant has a narrower policy of its own.
        selector: { matchExpressions: [{ key: "app", operator: "NotIn", values: ["home-assistant"] }] },
        ingressFrom: [fromTraefik(8080), {}, { namespace: "cnpg-system", ports: [{ port: 8000 }] }],
        egressTo: [{}],
        egressCidrs: [{ cidr: "192.168.100.5/32", ports: [{ port: 6638 }] }],
      }),
      { parent: this },
    );

    const mqtt = deployMosquitto({
      namespace: ns,
      parent: this,
      storageClassName: ctx.storageClassName,
      clients: ["zigbee2mqtt", "home-assistant"],
    });

    deployZigbee2mqtt({
      namespace: ns,
      mqttUrl: mqtt.url,
      mqttCredentials: mqtt.credentials["zigbee2mqtt"],
      parent: this,
      storageClassName: ctx.storageClassName,
      dns: ctx.dns,
      host: `z2m.internal.${DOMAIN}`,
    });

    this.haMqttPassword = mqtt.credentials["home-assistant"].password;

    deployHomeAssistant({
      namespace: ns,
      parent: this,
      storageClassName: ctx.storageClassName,
      dbStorageClassName: ctx.singleReplicaStorageClassName,
      dns: ctx.dns,
      host: `ha.internal.${DOMAIN}`,
    });
  }
}
