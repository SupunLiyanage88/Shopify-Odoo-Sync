import { AsyncLocalStorage } from "node:async_hooks";
import { ExecutionDeadlineError } from "./execution.server";

type SyncRequest = {
  url: string;
  headers: [string, string][];
  body: string;
};
type Forward = (request: SyncRequest) => Promise<Response>;

const scheduledTransport = new AsyncLocalStorage<{
  forward: Forward;
  remaining: number;
}>();
const scheduledRequestLimit = 240;

export function hasScheduledSyncTransport() {
  return Boolean(scheduledTransport.getStore());
}

export function assertSyncRequestBudget() {
  if (scheduledTransport.getStore()?.remaining === 0)
    throw new ExecutionDeadlineError(
      "This run reached its Cloudflare request budget. Remaining changes will resume next cycle.",
    );
}

export function withSyncTransport<T>(
  forward: Forward,
  run: () => Promise<T>,
  requestLimit = scheduledRequestLimit,
) {
  // Five-minute cycles use at most 69,120 outbound DO requests per UTC day.
  return scheduledTransport.run({ forward, remaining: requestLimit }, run);
}

export const syncFetch: typeof fetch = async (input, init) => {
  const transport = scheduledTransport.getStore();
  if (!transport) return fetch(input, init);
  assertSyncRequestBudget();
  transport.remaining--;

  const request = new Request(input, init);
  if (request.method !== "POST") throw new Error("Invalid scheduled API method.");
  return transport.forward({
    url: request.url,
    headers: [...request.headers],
    body: await request.text(),
  });
};

export async function forwardSyncRequest(
  request: Request,
  shop: string | undefined,
  odoo: string | undefined,
  send: typeof fetch = fetch,
): Promise<Response> {
  const { url, headers, body } = (await request.json()) as SyncRequest;
  const target = URL.parse(url);
  const odooOrigin = URL.parse(odoo ?? "")?.origin;
  const shopifyApi =
    target?.origin === `https://${shop}` &&
    (target.pathname === "/admin/oauth/access_token" ||
      /^\/admin\/api\/(?:\d{4}-\d{2}|unstable)\/graphql\.json$/.test(target.pathname));
  const odooApi =
    target?.origin === odooOrigin &&
    /^\/json\/2\/[\w.]+\/\w+$/.test(target?.pathname ?? "");
  if (
    !target ||
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    (!shopifyApi && !odooApi)
  ) {
    return new Response(null, { status: 403 });
  }
  return send(target.href, {
    method: "POST",
    headers: new Headers(headers),
    body,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}
