import { DISCOVERY_ENDPOINT, DISCOVERY_SHAPES, METABOB_API_KEY, PORT, RESOLVE_PATH, SELF_ENDPOINT, VESSEL_ID, VESSEL_NAME } from "./config.ts";
import { VIEW_SHAPE_ANSWERS, VIEW_SHAPE_CHANGES, viewShapeDescriptions, viewShapeInputs } from "./ui-views.ts";

export const REGISTRATION_PAYLOAD = {
  vesselId: VESSEL_ID,
  name: VESSEL_NAME,
  endpoint: SELF_ENDPOINT,
  shapes: [...DISCOVERY_SHAPES],
  shape_descriptions: viewShapeDescriptions(),
  shape_inputs: viewShapeInputs(),
  shape_answers: VIEW_SHAPE_ANSWERS,
  shape_changes: VIEW_SHAPE_CHANGES,
  shape_consumes: {},
  resolve_endpoint: `${SELF_ENDPOINT}${RESOLVE_PATH}`,
  resolve_request_format: "pointer",
  auth_scheme: "ApiKey",
  resolve_timeout_ms: 10_000,
  port: PORT,
  systemVessel: true,
} as const;

let lastStatus: "never" | "ok" | "failed" = "never";
let lastError: string | null = null;
let lastAttemptAt: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let cleanedStale = false;

const authHeaders = (): Record<string, string> => ({ "Content-Type": "application/json", ...(METABOB_API_KEY ? { Authorization: `ApiKey ${METABOB_API_KEY}` } : {}) });

async function purgeStaleRegistrations(): Promise<void> {
  if (cleanedStale) return;
  cleanedStale = true;
  try {
    const r = await fetch(`${DISCOVERY_ENDPOINT}/vessels`, { headers: authHeaders(), signal: AbortSignal.timeout(3000) });
    if (!r.ok) return;
    const raw = (await r.json()) as { vessels?: Array<{ vesselId?: string; name?: string }> } | Array<{ vesselId?: string; name?: string }>;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.vessels) ? raw.vessels : [];
    for (const v of list) {
      const id = String(v.vesselId ?? "");
      if (!id || id === VESSEL_ID) continue;
      if (v.name === VESSEL_NAME || id.startsWith(`${VESSEL_NAME}@`)) {
        await fetch(`${DISCOVERY_ENDPOINT}/vessels/${encodeURIComponent(id)}`, { method: "DELETE", headers: authHeaders(), signal: AbortSignal.timeout(3000) }).catch(() => {});
      }
    }
  } catch {}
}

export async function registerWithDiscovery(): Promise<void> {
  lastAttemptAt = Date.now();
  try {
    const res = await fetch(`${DISCOVERY_ENDPOINT}/register`, { method: "POST", headers: authHeaders(), body: JSON.stringify(REGISTRATION_PAYLOAD) });
    if (res.ok) { lastStatus = "ok"; lastError = null; void purgeStaleRegistrations(); }
    else { lastStatus = "failed"; lastError = `register returned ${res.status}`; }
  } catch (err) { lastStatus = "failed"; lastError = err instanceof Error ? err.message : String(err); }
}
export function startDiscoveryRegistration(): void {
  void registerWithDiscovery();
  if (timer) return;
  timer = setInterval(() => { void registerWithDiscovery(); }, 60_000);
  if (typeof timer.unref === "function") timer.unref();
}
export function stopDiscoveryRegistration(): void { if (timer) { clearInterval(timer); timer = null; } }
export async function deregisterFromDiscovery(): Promise<void> {
  stopDiscoveryRegistration();
  try { await fetch(`${DISCOVERY_ENDPOINT}/vessels/${encodeURIComponent(VESSEL_ID)}`, { method: "DELETE", headers: authHeaders(), signal: AbortSignal.timeout(3000) }); } catch {}
}
export function discoveryStatus() { return { endpoint: DISCOVERY_ENDPOINT, status: lastStatus, last_attempt_at: lastAttemptAt, last_error: lastError }; }
