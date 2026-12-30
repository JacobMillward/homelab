export type Visibility = "public" | "internal";

// "direct" is behind the WAN forward and "websecure" is on the LAN; internal routes must be on neither.
export function entryPointsFor(v: Visibility): string[] {
  return v === "public" ? ["websecure", "direct"] : ["mesh"];
}
