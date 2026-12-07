import { createRequestHandler } from "react-router";
import { withExecutionDeadline } from "../app/sync/execution.server";
import { forwardSyncRequest, withSyncTransport } from "../app/sync/transport.server";
import { runSyncCycle } from "../app/sync/worker.server";
import { withDatabase } from "./database";

interface Bindings {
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
    if (request.method !== "POST" || this.env.CLOUDFLARE_SYNC_ENABLED !== "true")
      return new Response(null, { status: 403 });

    const path = new URL(request.url).pathname;
    if (path === "/outbound")
      return forwardSyncRequest(request, this.env.ALLOWED_SHOP, this.env.ODOO_URL);
    if (path !== "/") return new Response(null, { status: 404 });

    const now = new Date();
    const outbound = this.env.SYNC_RUNNER.getByName("shopify-odoo-outbound");
    await withDatabase(this.env.DATABASE.connectionString, () =>
      withExecutionDeadline(now.getTime() + 4 * 60_000, () =>
        withSyncTransport(
          (body) => outbound.fetch(new Request("https://sync.internal/outbound", {
            method: "POST",
            body: JSON.stringify(body),
          })),
          () => runSyncCycle(now),
        ),
      ),
    );
    return new Response(null, { status: 204 });
  }
}

export default {
  fetch(request: Request, env: Bindings) {
    return withDatabase(env.DATABASE.connectionString, () => handleRequest(request));
  },
  async scheduled(_controller: unknown, env: Bindings) {
    if (env.CLOUDFLARE_SYNC_ENABLED !== "true") return;
    const response = await env.SYNC_RUNNER.getByName("shopify-odoo").fetch(
      new Request("https://sync.internal/", { method: "POST" }),
    );
    if (!response.ok) throw new Error(`Scheduled sync returned HTTP ${response.status}.`);
  },
};
