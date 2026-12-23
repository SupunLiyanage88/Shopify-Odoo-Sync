import { expect, test, vi } from "vitest";
import {
  forwardSyncRequest,
  syncFetch,
  withSyncTransport,
} from "../app/sync/transport.server";

const shop = "test.myshopify.com";
const odoo = "https://test.odoo.com";
const graphql = `https://${shop}/admin/api/2026-10/graphql.json`;
const inventory = `${odoo}/json/2/product.product/read`;

test("scheduled Shopify and Odoo requests use the internal transport after 50 calls", async () => {
  const forward = vi.fn(async () => new Response("ok"));
  await withSyncTransport(forward, async () => {
    for (let count = 0; count < 55; count++) {
      const response = await syncFetch(count % 2 ? graphql : inventory, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(await response.text()).toBe("ok");
    }
  });
  expect(forward).toHaveBeenCalledTimes(55);
});

test("scheduled requests stop before sending once the cycle budget is spent", async () => {
  const forward = vi.fn(async () => new Response(null, { status: 204 }));
  await withSyncTransport(forward, async () => {
    for (let count = 0; count < 240; count++) {
      await syncFetch(graphql, { method: "POST", body: "{}" });
    }
    await expect(syncFetch(graphql, { method: "POST" })).rejects.toMatchObject({
      rejected: true,
    });
  });
  expect(forward).toHaveBeenCalledTimes(240);
});

test("the internal forwarder sends credentials only to configured HTTPS API endpoints", async () => {
  const call = vi.fn<typeof fetch>(async () => new Response("upstream", { status: 429 }));
  const makeEnvelope = (url: string) => new Request("https://sync.internal/outbound", {
    method: "POST",
    body: JSON.stringify({
      url,
      headers: [["x-shopify-access-token", "test-token"]],
      body: "{}",
    }),
  });
  const response = await forwardSyncRequest(makeEnvelope(graphql), shop, odoo, call);
  expect(response.status).toBe(429);
  expect(call).toHaveBeenCalledWith(graphql, expect.objectContaining({
    method: "POST",
    redirect: "error",
    body: "{}",
    headers: expect.any(Headers),
  }));
  const [, init] = call.mock.calls[0];
  expect(new Headers(init?.headers).get("x-shopify-access-token")).toBe("test-token");

  for (const url of [
    "https://another.myshopify.com/admin/api/2026-10/graphql.json",
    "http://test.odoo.com/json/2/product.product/read",
    "https://test.odoo.com/other",
    "https://test.myshopify.com@other.example/admin/oauth/access_token",
  ]) {
    expect((await forwardSyncRequest(makeEnvelope(url), shop, odoo, call)).status).toBe(403);
  }
  expect(call).toHaveBeenCalledTimes(1);
});
