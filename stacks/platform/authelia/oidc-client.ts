import * as pulumi from "@pulumi/pulumi";
import * as random from "@pulumi/random";

export interface OidcClientArgs {
  redirectUris: pulumi.Input<string>[];
  scopes?: string[];
  authorizationPolicy?: string;
  userinfoSignedResponseAlg?: string;
  claimsPolicy?: string;
}

export interface OidcClientSpec {
  clientId: pulumi.Output<string>;
  clientSecret: pulumi.Output<string>;
  clientName: string;
  redirectUris: pulumi.Input<string>[];
  scopes: string[];
  authorizationPolicy: string;
  userinfoSignedResponseAlg?: string;
  claimsPolicy?: string;
}

export function createOidcClient(
  name: string,
  args: OidcClientArgs,
): OidcClientSpec {
  const clientId = new random.RandomPassword(`${name}-oidc-client-id`, {
    length: 32,
    special: false,
  });
  const clientSecret = new random.RandomPassword(`${name}-oidc-client-secret`, {
    length: 64,
    special: false,
  });

  return {
    clientId: clientId.result,
    clientSecret: clientSecret.result,
    clientName: name,
    redirectUris: args.redirectUris,
    scopes: args.scopes ?? ["openid", "profile", "email"],
    authorizationPolicy: args.authorizationPolicy ?? "one_factor",
    userinfoSignedResponseAlg: args.userinfoSignedResponseAlg,
    claimsPolicy: args.claimsPolicy,
  };
}
