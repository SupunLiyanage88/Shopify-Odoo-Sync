import { afterEach, expect, test, vi } from "vitest";
import type { LoaderFunctionArgs } from "react-router";
vi.mock("../app/sync/worker.server", () => ({ runSyncCycle: vi.fn() }));
import { runSyncCycle } from "../app/sync/worker.server";
import { loader } from "../app/routes/cron.sync";
afterEach(() => vi.unstubAllEnvs());
const request = (secret?: string) =>
  ({
    request: new Request("https://app.example/cron/sync", {
      headers: secret ? { Authorization: `Bearer ${secret}` } : {},
    }),
    params: {},
    context: {},
  }) as LoaderFunctionArgs;
test("cron fails closed when secret is missing", async () => {
  vi.stubEnv("CRON_SECRET", "");
  vi.stubEnv("VERCEL_ENV", "production");
  expect((await loader(request())).status).toBe(503);
  expect(runSyncCycle).not.toHaveBeenCalled();
});
test("cron rejects unauthenticated and wrong-secret calls", async () => {
  vi.stubEnv("CRON_SECRET", "a".repeat(48));
  vi.stubEnv("VERCEL_ENV", "production");
  expect((await loader(request())).status).toBe(401);
  expect((await loader(request("wrong"))).status).toBe(401);
  expect(runSyncCycle).not.toHaveBeenCalled();
});
test("cron cannot process inventory from a preview deployment", async () => {
  vi.stubEnv("CRON_SECRET", "a".repeat(48));
  vi.stubEnv("VERCEL_ENV", "preview");
  expect((await loader(request("a".repeat(48)))).status).toBe(403);
  expect(runSyncCycle).not.toHaveBeenCalled();
});
test("authenticated production cron awaits its durable processing and prevents caching", async () => {
  vi.stubEnv("CRON_SECRET", "a".repeat(48));
  vi.stubEnv("VERCEL_ENV", "production");
  const response = await loader(request("a".repeat(48)));
  expect(response.status).toBe(200);
  expect(runSyncCycle).toHaveBeenCalledOnce();
  expect(response.headers.get("Cache-Control")).toContain("no-store");
});
