export type Visibility = "public" | "internal";

// "public" is the entry point the VPS tunnel targets; internal routes must never be on it.
export function entryPointsFor(v: Visibility): string[] {
  return v === "public" ? ["websecure", "public"] : ["websecure"];
}
