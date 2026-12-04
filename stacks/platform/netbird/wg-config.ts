export const WG_PRIVATE_KEY_PLACEHOLDER = "__HOME_WG_PRIVATE_KEY__";
export const WG_PSK_PLACEHOLDER = "__HOME_WG_PSK__";

export interface HomeWgConfigArgs {
  address: string;
  vpsPublicKey: string;
  vpsIp: string;
  vpsTunnelIp: string;
  postUp: string[];
  postDown: string[];
}

export function buildHomeWgConfig(args: HomeWgConfigArgs): string {
  return `[Interface]
Address = ${args.address}
PrivateKey = ${WG_PRIVATE_KEY_PLACEHOLDER}
${args.postUp.map((c) => `PostUp = ${c}`).join("\n")}
${args.postDown.map((c) => `PostDown = ${c}`).join("\n")}

[Peer]
PublicKey = ${args.vpsPublicKey}
PresharedKey = ${WG_PSK_PLACEHOLDER}
Endpoint = ${args.vpsIp}:51820
AllowedIPs = ${args.vpsTunnelIp}/32
PersistentKeepalive = 25
`;
}
