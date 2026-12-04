export const HYBRID_TLS_SPEC = { minVersion: "VersionTLS13", curvePreferences: ["X25519MLKEM768"] };

// For hosts with Android clients, whose platform TLS may not offer the hybrid group.
export const COMPAT_TLS_SPEC = { minVersion: "VersionTLS13" };
export const COMPAT_TLS_OPTION = "compat";
