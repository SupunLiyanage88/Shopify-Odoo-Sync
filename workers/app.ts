import { createRequestHandler } from "react-router";
import { withExecutionDeadline } from "../app/sync/execution.server";
import { forwardSyncRequest, withSyncTransport } from "../app/sync/transport.server";
import { runSyncCycle } from "../app/sync/worker.server";
import { withDatabase } from "./database";

interface Bindings {
  CONNECTOR_PREVIEW?: string;
  DATABASE: { connectionString: string };
  SYNC_RUNNER: {
    getByName(name: string): { fetch(request: Request): Promise<Response> };
  };
  CLOUDFLARE_SYNC_ENABLED?: string;
  ALLOWED_SHOP?: string;
  ODOO_URL?: string;
}

const handleRequest = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

export class SyncRunner {
  constructor(_state: unknown, private readonly env: Bindings) {}

  async fetch(request: Request): Promise<Response> {
    if (this.env.CONNECTOR_PREVIEW === "true" || request.method !== "POST" || this.env.CLOUDFLARE_SYNC_ENABLED !== "true")
      return new Response(null, { status: 403 });

    const path = new URL(request.url).pathname;
    if (path === "/outbound")
      return forwardSyncRequest(request, this.env.ALLOWED_SHOP, this.env.ODOO_URL);
    if (path !== "/" && path !== "/prices")
      return new Response(null, { status: 404 });

    const now = new Date();
    const prices = path === "/prices";
    const outbound = this.env.SYNC_RUNNER.getByName("shopify-odoo-outbound");
    await withDatabase(this.env.DATABASE.connectionString, () =>
      withExecutionDeadline(now.getTime() + (prices ? 1 : 3) * 60_000, () =>
        withSyncTransport(
          (body) => outbound.fetch(new Request("https://sync.internal/outbound", {
            method: "POST",
            body: JSON.stringify(body),
          })),
          () => runSyncCycle(now, prices ? "prices" : "stock"),
          prices ? 70 : 170,
        ),
      ),
    );
    return new Response(null, { status: 204 });
  }
}

export default {
  fetch(request: Request, env: Bindings) {
    if (env.CONNECTOR_PREVIEW === "true") {
      const root = new URL(request.url).pathname === "/";
      return new Response(
        "Shopify–Odoo build preview. Store access, webhooks and sync are disabled.",
        {
          status: root && ["GET", "HEAD"].includes(request.method) ? 200 : 403,
          headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
        },
      );
    }
    return withDatabase(env.DATABASE.connectionString, () => handleRequest(request));
  },
  async scheduled(_controller: unknown, env: Bindings) {
    if (env.CONNECTOR_PREVIEW === "true" || env.CLOUDFLARE_SYNC_ENABLED !== "true") return;
    const runner = env.SYNC_RUNNER.getByName("shopify-odoo");
    async function run(path: string) {
      const response = await runner.fetch(new Request(`https://sync.internal${path}`, {
        method: "POST",
      }));
      if (!response.ok)
        throw new Error(`Scheduled sync for ${path} returned HTTP ${response.status}.`);
    }
    try {
      await run("/");
    } finally {
      await run("/prices");
    }
  },
};
