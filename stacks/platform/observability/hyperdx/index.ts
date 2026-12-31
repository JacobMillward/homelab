import * as pulumi from "@pulumi/pulumi";
import { ALERTS } from "./api";
import { HyperdxAlert, HyperdxDashboard, HyperdxWebhook } from "./resources";
import { HEALTH_DASHBOARD, buildDashboardBody } from "./health";

export interface HyperdxConfigArgs {
  endpoint: pulumi.Input<string>;
  apiKey: pulumi.Input<string>;
  webhookUrl: pulumi.Input<string>;
  webhookToken: pulumi.Input<string>;
  topic: string;
}

export class HyperdxConfig extends pulumi.ComponentResource {
  readonly healthDashboardId: pulumi.Output<string>;

  constructor(name: string, args: HyperdxConfigArgs, opts?: pulumi.ComponentResourceOptions) {
    super("platform:observability:HyperdxConfig", name, {}, opts);
    const childOpts = { parent: this };
    const client = { endpoint: args.endpoint, apiKey: pulumi.secret(args.apiKey) };

    const webhook = new HyperdxWebhook(
      "ntfy-webhook",
      { client, name: "ntfy", url: args.webhookUrl, token: args.webhookToken, topic: args.topic },
      childOpts,
    );

    this.healthDashboardId = new HyperdxDashboard(
      "health-dashboard",
      // The provider fills in the connection id.
      { client, def: buildDashboardBody(HEALTH_DASHBOARD, "") },
      childOpts,
    ).dashboardId;

    for (const def of ALERTS) {
      new HyperdxAlert(
        `alert-${def.id}`,
        { client, def, webhookId: webhook.webhookId },
        childOpts,
      );
    }
  }
}
