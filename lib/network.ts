export const DOMAIN = "millward-yuan.net";
export const TRAEFIK_IP = "192.168.100.20";
export const TRAEFIK_PUBLIC_IP = "192.168.100.23";
// ClusterIP of traefik-internal. Fixed, because the node's hosts file points at it.
export const TRAEFIK_MESH_IP = "10.96.0.20";
export const LB_POOL = { start: "192.168.100.20", stop: "192.168.100.49" };

// Cilium LB-IPAM reads this annotation; spec.loadBalancerIP is deprecated.
export const lbIpAnnotation = (ip: string) => ({ "lbipam.cilium.io/ips": ip });
