import { mkdtempSync, rmSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workspace = mkdtempSync(join(tmpdir(), "human-surface-test-"));
process.env.WORKSPACE_ROOT = workspace;
process.once("exit", () => rmSync(workspace, { recursive: true, force: true }));

// THE TEST CALLER. Every write route needs a caller (src/inbound-auth.ts). A run gets its own
// throwaway node key, which src/caller-credential.ts authenticates locally as this vessel's
// own, so a test write sends `Authorization: ApiKey <it>` (testAuth below) and never the live
// fleet key: the live keys are dropped here. Identity points at an address nothing answers,
// so any other key fails closed unless a test stands up its own identity stub.
process.env.METABOB_API_KEY = `test-node-key-${crypto.randomUUID()}`;
process.env.IDENTITY_VESSEL_URL = "http://127.0.0.1:9";

/** The header a test write carries: this run's own node key. */
export function testAuth(): { Authorization: string } {
  return { Authorization: `ApiKey ${process.env.METABOB_API_KEY}` };
}

// THE RUNTIME'S OWN GLOBALS, taken here because the preload runs before any test file. In ONE bun process
// (pull-sync's gate runs the whole suite that way) a file can leave the globals replaced: a UI file registers
// happy-dom at load and unregisters only in an afterAll, which never runs when a later top-level import of the
// file throws (the gate's tree has no ui/node_modules, so `react` does not resolve); and a file that stubs
// globalThis.fetch at load leaves its stub. happy-dom's Request drops the forbidden Origin header and its fetch
// is not the runtime's, so a later file that reads Origin or talks to a real local server measures the wrong
// thing. A file that does should call restoreNativeGlobals() first.
// NO REAL NETWORK. A test reaches only servers this process stood up (Bun.serve), on loopback; any other URL
// throws, naming it. Run on a host that serves a substrate, a fetch that fell through a test's fake would
// otherwise reach the live vessels on their localhost ports; with no network it would fail as refused, so a
// suite that passes in a throwaway could still read and write live state on a host.
const OWN_PORTS = new Set<number>();
const serve = Bun.serve.bind(Bun);
(Bun as { serve: typeof Bun.serve }).serve = ((options: Parameters<typeof Bun.serve>[0]) => {
  const server = serve(options);
  if (typeof server.port === "number") OWN_PORTS.add(server.port);
  return server;
}) as typeof Bun.serve;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** Whether a test may fetch `url`: a loopback port one of this run's own servers holds. */
export function ownServer(url: string): boolean {
  try {
    const u = new URL(url);
    return LOOPBACK.has(u.hostname) && OWN_PORTS.has(Number(u.port));
  } catch {
    return false;
  }
}
const realFetch = globalThis.fetch;
const guardedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!ownServer(url)) return Promise.reject(new TypeError(`test fetch refused: ${url} is not a server this test run stood up`));
  return realFetch(input, init);
}) as typeof fetch;
globalThis.fetch = guardedFetch;

const NATIVE = { fetch: guardedFetch, Request: globalThis.Request, Response: globalThis.Response, Headers: globalThis.Headers };

/** Put back the runtime's fetch/Request/Response/Headers, unregistering a happy-dom an earlier file left behind. */
export async function restoreNativeGlobals(): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  Object.assign(globalThis, NATIVE);
}

// A SIGNED-IN PERSON (src/person-session.ts). A person's row (an ask, a verdict) needs one, so a test that writes
// one opens a session and sends its cookie. Nothing reaches identity: the session is held
// in this process only, as a sign-in would hold it.
/** Open a person session; the Cookie header value that names it. */
export async function signedInCookie(userId = "user:person-a", name: string | null = "Person A"): Promise<string> {
  const { openSession } = await import("../src/person-session.ts");
  const { id } = openSession({ apiKey: `test-key-${userId}`, userId, orgId: null, email: null, name, expiresAt: Date.now() + 900_000 });
  return `sf_person=${id}`;
}

// THE SURFACE'S VIEWS (src/ui-views.ts) are a file under the same WORKSPACE_ROOT plus a module cache, so a file that
// writes a view calls this before and after, and the next file draws each region's default.
/** Remove the views file and forget its cache. */
export async function forgetViews(): Promise<void> {
  const uiViews = (await import("../src/ui-views.ts")) as { resetViewsForTest?: () => void };
  uiViews.resetViewsForTest?.();
  const impulses = (await import("../src/routes/impulses.ts")) as { resetWalSyncForTest?: () => void };
  impulses.resetWalSyncForTest?.();
}

// REACT IS DRAINED BEFORE THE DOM GOES. A UI test renders React roots into happy-dom and unregisters happy-dom in its
// afterAll. React's scheduler runs its work loop as a macrotask (performWorkUntilDeadline), so a render that a late
// query or timer scheduled can run AFTER the unregister and read `window.event` with no window: an "Unhandled error
// between tests" that fails the file although its tests passed. teardownDom() unmounts every root the file created
// (trackRoot), lets React flush inside act(), waits for the scheduler's queue to empty (an idle-priority callback runs
// only after every queued task), and only then unregisters. Never catch, filter or delay the error instead.
const UI_SRC = new URL("../ui/src/", import.meta.url).pathname;
const liveRoots = new Set<{ unmount(): void }>();

/** Record a React root so teardownDom() unmounts it. Returns the root. */
export function trackRoot<R extends { unmount(): void }>(root: R): R {
  liveRoots.add(root);
  return root;
}

/** Unmount every tracked root, drain React's scheduler, then unregister happy-dom (when `unregister` is not false). */
export async function teardownDom(opts: { unregister?: boolean } = {}): Promise<void> {
  const React = (await import(Bun.resolveSync("react", UI_SRC))) as { act: (cb: () => Promise<void>) => Promise<void> };
  const Scheduler = (await import(Bun.resolveSync("scheduler", Bun.resolveSync("react-dom/client", UI_SRC)))) as {
    unstable_scheduleCallback: (priority: number, cb: () => void) => unknown;
    unstable_IdlePriority: number;
  };
  await React.act(async () => {
    for (const root of liveRoots) root.unmount();
  });
  liveRoots.clear();
  await new Promise<void>((resolve) => Scheduler.unstable_scheduleCallback(Scheduler.unstable_IdlePriority, () => resolve()));
  if (opts.unregister !== false && GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
}
