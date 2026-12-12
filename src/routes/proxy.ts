import { Hono, type Context, type MiddlewareHandler } from "hono";
import { DISCOVERY_ENDPOINT, HOST, METABOB_API_KEY, PORT, publicOrigin } from "../config.ts";
import { remoteOf } from "../inbound-auth.ts";
import { isWritePointerType } from "../caller-credential.ts";
import { getRenderPolicy, subscribe } from "../store.ts";
import { FRAME_MAX_BYTES, frameSessionOf, readFrame, storeFrame } from "../page-frame.ts";
import { unnamePeople } from "../unname.ts";
import { arrivedOverTls, closeSession, keySignInAvailable, loginAllowed, noteLoginFailure, openSession, sessionOf, signInWithKey, viewOf } from "../person-session.ts";
import { DEFAULT_VIEWS, PAGE_ENTRIES, VERDICT_READERS, VIEW_REGIONS, currentView, type ViewRegion } from "../ui-views.ts";
import { syncViewsFromWal } from "./impulses.ts";

export const proxyRouter = new Hono();

export function cookieSecure(c: Context): boolean { return arrivedOverTls(c.req.url, c.req.header("x-forwarded-proto"), remoteOf(c)); }
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
export function isOwnOrigin(origin: string, reqUrlOrHost?: string): boolean {
  const pub = publicOrigin();
  if (pub && origin === pub) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    let reqHost = "";
    if (reqUrlOrHost) {
      try {
        reqHost = reqUrlOrHost.includes("://") ? new URL(reqUrlOrHost).host : reqUrlOrHost.trim();
      } catch {
        reqHost = "";
      }
    }
    const isLocal = LOOPBACK_HOSTS.has(u.hostname) || u.hostname === HOST;
    if (isLocal && (u.port === "" || u.port === String(PORT))) return true;
    if (reqHost && u.host.toLowerCase() === reqHost.toLowerCase() && (isLocal || !pub)) return true;
    return false;
  } catch { return false; }
}
export function corsHeaders(c: Context): Record<string, string> {
  const origin = c.req.header("origin");
  return origin && isOwnOrigin(origin, c.req.header("host") ?? c.req.url) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
}
export const refuseForeignOriginWrites: MiddlewareHandler = async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && !isOwnOrigin(origin, c.req.header("host") ?? c.req.url)) return c.json({ error: "foreign_origin_refused" }, 403);
  }
  await next();
};

async function viaDiscovery(pointer: Record<string, unknown>, apiKey: string): Promise<Response> {
  return fetch(`${DISCOVERY_ENDPOINT}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `ApiKey ${apiKey}` },
    body: JSON.stringify({ pointer }),
    signal: AbortSignal.timeout(15_000),
  });
}

proxyRouter.get("/session", (c) => {
  const sess = sessionOf(c.req.header("cookie"));
  return c.json({ signedIn: sess !== null, keySignInAvailable: keySignInAvailable(), ...(sess ? viewOf(sess) : {}) });
});

proxyRouter.post("/session", async (c) => {
  if (!loginAllowed()) return c.json({ error: "too_many_attempts" }, 429);
  const body = (await c.req.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key.trim() : "";
  if (!key) return c.json({ error: "key_required" }, 400);
  const res = await signInWithKey(key);
  if (!res.ok) { noteLoginFailure(); return c.json({ error: res.error }, res.status as 401); }
  const { cookie } = openSession(res.session, Date.now(), cookieSecure(c));
  c.header("Set-Cookie", cookie);
  return c.json({ signedIn: true, ...viewOf(res.session) });
});

proxyRouter.delete("/session", (c) => {
  const clear = closeSession(c.req.header("cookie"), cookieSecure(c));
  c.header("Set-Cookie", clear);
  return c.json({ signedIn: false });
});

proxyRouter.get("/views/:region", async (c) => {
  await syncViewsFromWal();
  const region = c.req.param("region") as ViewRegion;
  if (!VIEW_REGIONS.includes(region)) return c.json({ error: "unknown_region" }, 404);
  const v = currentView(region);
  const drawsDefault = !v.isComponentView && JSON.stringify(v.entries) === JSON.stringify(DEFAULT_VIEWS[region].entries);
  return c.json({
    id: v.id, region: v.region, revision: v.revision, catalogId: v.catalogId, reads: v.reads, components: v.components,
    isComponentView: v.isComponentView === true, above: PAGE_ENTRIES, entries: v.entries,
    faces: v.faces, readers: VERDICT_READERS, notDrawn: v.notDrawn, writtenBy: v.writtenBy,
    writtenAt: v.writtenAt, isDefault: v.isDefault, drawsDefault, intervalMs: getRenderPolicy().recheck.intervalMs,
  });
});

const handleResolve = async (c: Context) => {
  const body = (await c.req.json().catch(() => null)) as { pointer?: Record<string, unknown> } | null;
  const pointer = body?.pointer && typeof body.pointer === "object" ? body.pointer : (body as Record<string, unknown> | null);
  if (!pointer || typeof pointer.type !== "string") return c.json({ error: "Missing pointer.type" }, 400);
  const sess = sessionOf(c.req.header("cookie"));
  if ((isWritePointerType(pointer.type) || pointer.type === "human_input") && !sess) return c.json({ error: "sign_in_required" }, 401);
  const key = sess?.apiKey ?? process.env.METABOB_API_KEY ?? METABOB_API_KEY;
  if (!key) return c.json({ error: "no_api_key" }, 503);
  const up = await viaDiscovery(pointer, key);
  const ct = up.headers.get("content-type") ?? "application/json";
  if (ct.includes("application/json")) {
    const data = await up.json().catch(() => null);
    return c.json(unnamePeople(data, sess?.userId ?? null) as object, up.status as 200);
  }
  return new Response(up.body, { status: up.status, headers: { "Content-Type": ct } });
};
proxyRouter.post("/resolve", handleResolve);
proxyRouter.post("/discovery/resolve", handleResolve);
proxyRouter.post("/api/discovery/resolve", handleResolve);

proxyRouter.post("/page-frame", async (c) => {
  const fsess = frameSessionOf(c.req.header("cookie"));
  if (!fsess) return c.json({ error: "no_frame_session" }, 401);
  const ct = c.req.header("content-type") ?? "";
  let source = "";
  if (ct.includes("application/json")) {
    const b = (await c.req.json().catch(() => null)) as { source?: unknown } | null;
    source = typeof b?.source === "string" ? b.source : "";
  } else source = await c.req.text();
  if (!source.trim()) return c.json({ error: "empty_frame" }, 400);
  if (source.length > FRAME_MAX_BYTES) return c.json({ error: "frame_too_large" }, 413);
  const id = storeFrame(fsess, source);
  return c.json({ id, url: `/api/page-frame/${id}` });
});

proxyRouter.get("/page-frame/:id", (c) => {
  const doc = readFrame(frameSessionOf(c.req.header("cookie")), c.req.param("id"));
  return doc ? new Response(doc, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } }) : c.text("Not found", 404);
});

proxyRouter.get("/events", () => {
  let off: (() => void) | null = null;
  const stream = new ReadableStream({
    start(ctrl) {
      const enc = new TextEncoder();
      ctrl.enqueue(enc.encode(": ok\n\n"));
      off = subscribe((ev) => { try { ctrl.enqueue(enc.encode(`event: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`)); } catch {} });
    },
    cancel() { off?.(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
});
proxyRouter.post("/discovery/resolve", handleResolve);
