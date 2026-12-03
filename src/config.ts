function envInt(name: string, fallback: number): number {
  const n = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}
export const PORT = envInt("PORT", 8310);
export const HOST = process.env.HOST ?? "0.0.0.0";
export const SERVER_IDLE_TIMEOUT_S = 30;
export const VESSEL_ID = process.env.HUMAN_SURFACE_VESSEL_ID ?? process.env.VESSEL_ID ?? "human-surface-vessel";
export const VESSEL_NAME = "human-surface-vessel";
export const DISCOVERY_ENDPOINT = process.env.DISCOVERY_ENDPOINT ?? process.env.DISCOVERY_VESSEL_ENDPOINT ?? "http://127.0.0.1:8100";
export const IDENTITY_VESSEL_URL = (process.env.IDENTITY_VESSEL_URL ?? "").trim();
export const METABOB_API_KEY = process.env.METABOB_API_KEY ?? "";
export const SELF_ENDPOINT = `http://127.0.0.1:${PORT}`;
export const RESOLVE_PATH = "/v2/impulses/resolve";

export function publicOriginRefusal(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.HUMAN_SURFACE_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return "not https";
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(u.hostname)) return "not a host name";
    if (raw !== u.origin) return "not exactly an origin: https://host[:port], with no path, query, user or trailing slash";
    return null;
  } catch { return "not a URL"; }
}
export function publicOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.HUMAN_SURFACE_PUBLIC_URL?.trim();
  return raw && publicOriginRefusal(env) === null ? raw : null;
}

export const DISCOVERY_SHAPES = [
  "uiQuestion_write",
  "uiQuestion",
  "human_input",
  "renderPolicy",
  "renderPolicy_write",
  "human_surface:ui_view",
  "uiViewState",
  "uiView_write",
  "surface_watch",
] as const;
export type DiscoveryShape = (typeof DISCOVERY_SHAPES)[number];
export const config = Object.freeze({ PORT, HOST, VESSEL_ID, VESSEL_NAME, DISCOVERY_ENDPOINT, SELF_ENDPOINT, RESOLVE_PATH, DISCOVERY_SHAPES });
export default config;
