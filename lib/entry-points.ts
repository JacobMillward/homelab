export type Visibility = "public" | "internal";

// "direct" is the entry point behind the WAN forward; internal routes must never be on it.
export function entryPointsFor(v: Visibility): string[] {
  return v === "public" ? ["websecure", "direct"] : ["websecure"];
}
