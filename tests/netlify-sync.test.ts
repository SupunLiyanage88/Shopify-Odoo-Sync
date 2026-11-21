import { afterEach, expect, test, vi } from "vitest";
import { runSyncCycle } from "../app/sync/worker.server";
import dispatch from "../netlify/functions/schedule-sync";
import sync from "../netlify/functions/sync-background";

vi.mock("../app/sync/worker.server", () => ({ runSyncCycle: vi.fn() }));

const secret = "s".repeat(48);
const production = {
  deploy: { context: "production", published: true },
  site: { url: "https://odoosync.netlify.app" },
};
const preview = {
  ...production,
  deploy: { context: "deploy-preview", published: false },
};
const request = (token?: string, method = "POST") =>
  new Request(`${production.site.url}/.netlify/functions/sync-background`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("only a published production schedule dispatches the background worker", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("CRON_SECRET", "");
  await dispatch(request(), production);
  vi.stubEnv("CRON_SECRET", secret);
  await dispatch(request(), preview);
  expect(fetch).not.toHaveBeenCalled();
  await dispatch(request(), production);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(request().url), {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
    redirect: "error",
  });
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(dispatch(request(), production)).rejects.toThrow("404");
});

test("the background worker requires an authenticated POST on published production", async () => {
  vi.stubEnv("CRON_SECRET", secret);
  await sync(request(secret), preview);
  await sync(request(secret), {
    ...production,
    deploy: { ...production.deploy, published: false },
  });
  await sync(request("wrong"), production);
  await sync(request(secret, "GET"), production);
  expect(runSyncCycle).not.toHaveBeenCalled();
  await sync(request(secret), production);
  expect(runSyncCycle).toHaveBeenCalledExactlyOnceWith(expect.any(Date));
});
