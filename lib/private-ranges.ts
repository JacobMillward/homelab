// RFC 1918 plus the NetBird CGNAT range: sources allowed on routes that must never be reachable from the internet.
export const PRIVATE_SOURCE_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"];
