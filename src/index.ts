import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { Hono, type MiddlewareHandler } from "hono";
import { DISCOVERY_SHAPES, HOST, PORT, SERVER_IDLE_TIMEOUT_S, VESSEL_ID, VESSEL_NAME, publicOrigin, publicOriginRefusal } from "./config.ts";
import { deregisterFromDiscovery, discoveryStatus, startDiscoveryRegistration } from "./discovery-registration.ts";
import { inboundAuthCounts } from "./inbound-auth.ts";
import { FRAME_PATH, FRAME_POLICY, frameSessionOf, newFrameSessionCookie } from "./page-frame.ts";
import { impulsesRouter, syncWalState } from "./routes/impulses.ts";
import { cookieSecure, corsHeaders, proxyRouter, refuseForeignOriginWrites } from "./routes/proxy.ts";
import { counts } from "./store.ts";
import { bundleStatus } from "./ui-view.ts";
import { ensureUiBundleFresh } from "./surface-watch.ts";

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self'", "connect-src 'self'", "style-src 'self'",
  "img-src 'self' data:", "frame-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

export const contentSecurityPolicy: MiddlewareHandler = async (c, next) => {
  await next();
  const isFrame = (c.req.method === "GET" || c.req.method === "HEAD") && FRAME_PATH.test(new URL(c.req.url).pathname);
  const res = c.res;
  const headers = new Headers(res.headers);
  headers.set("Content-Security-Policy", isFrame ? FRAME_POLICY : CONTENT_SECURITY_POLICY);
  c.res = undefined as unknown as Response;
  c.res = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

export const app = new Hono();
app.use("*", contentSecurityPolicy);
app.use("/api/*", async (c, next) => {
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...corsHeaders(c), "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
  await next();
  for (const [k, v] of Object.entries(corsHeaders(c))) c.res.headers.set(k, v);
});
app.use("/api/*", refuseForeignOriginWrites);

app.get("/health", (c) => c.json({
  status: "ok", service: VESSEL_NAME, vessel_id: VESSEL_ID, shapes: [...DISCOVERY_SHAPES],
  counts: counts(), bundle: bundleStatus(), discovery: discoveryStatus(),
  inbound_auth: inboundAuthCounts(), public_origin: publicOrigin(), public_origin_refusal: publicOriginRefusal(),
  timestamp: new Date().toISOString(),
}));

app.route("/v2/impulses", impulsesRouter);
app.route("/api", proxyRouter);

const DIST_DIR = resolve(import.meta.dir, "../ui/dist");
app.get("*", async (c) => {
  const pathname = new URL(c.req.url).pathname;
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = resolve(DIST_DIR, rel);
  const filePath = candidate.startsWith(DIST_DIR) && existsSync(candidate) ? candidate : join(DIST_DIR, "index.html");
  const headers = new Headers();
  if (!frameSessionOf(c.req.header("cookie"))) headers.set("Set-Cookie", newFrameSessionCookie(cookieSecure(c)));
  if (!existsSync(filePath)) { headers.set("Content-Type", "text/html; charset=utf-8"); return new Response("<!doctype html><div id=root></div>", { status: 200, headers }); }
  return new Response(Bun.file(filePath), { headers });
});

async function start(): Promise<void> {
  await ensureUiBundleFresh();
  await syncWalState().catch(() => {});
  startDiscoveryRegistration();
  const server = Bun.serve({ port: PORT, hostname: HOST, idleTimeout: SERVER_IDLE_TIMEOUT_S, fetch: app.fetch });
  console.log(`[human-surface] listening on ${HOST}:${server.port}`);
  const stop = async () => { await deregisterFromDiscovery(); server.stop(true); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

if (import.meta.main) void start();
