import { VpsServer } from "./server";

const vps = new VpsServer();

export const vpsIp = vps.ipv4Address;
export const vpsIpv6 = vps.ipv6Address;
export const vpsWgPublicKey = vps.vpsWgPublicKey;
export const homeWgPrivateKey = vps.homeWgPrivateKey;
export const homeWgPublicKey = vps.homeWgPublicKey;
export const wgPresharedKey = vps.wgPresharedKey;
export const relayAuthSecret = vps.relayAuthSecret;
export const relayAddress = vps.relayAddress;
export const stunAddress = vps.stunAddress;

