export type Visibility = "public" | "internal";

// "public" is the VPS tunnel entry point and "direct" the home-IP one; internal routes must never be on either.
export function entryPointsFor(v: Visibility): string[] {
  return v === "public" ? ["websecure", "public", "direct"] : ["websecure"];
}
