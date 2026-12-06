import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SyncActivity from "../app/components/sync-activity";

const hooks = vi.hoisted(() => ({
  activity: { state: "checking" },
  effect: undefined as undefined | (() => () => void),
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: () => [
    hooks.activity,
    (value: typeof hooks.activity) => {
      hooks.activity = value;
    },
  ],
  useEffect: (effect: () => () => void) => {
    hooks.effect = effect;
  },
}));

class FakeDocument extends EventTarget {
  hidden = false;

  setHidden(hidden: boolean) {
    this.hidden = hidden;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

let page: FakeDocument;
let cleanup: (() => void) | undefined;
const render = () => renderToStaticMarkup(createElement(SyncActivity));
beforeEach(() => {
  hooks.activity = { state: "checking" };
  vi.useFakeTimers();
  page = new FakeDocument();
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", { location: { search: "?shop=test.myshopify.com" } });
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("polling starts and stops motion with actual activity and recovers from failure", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ state: "running", activeCycle: true }),
    )
    .mockResolvedValueOnce(Response.json({ state: "stopped" }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(
      Response.json({ state: "running", activeCycle: true }),
    )
    .mockResolvedValueOnce(Response.json({ state: "stopped" }));
  vi.stubGlobal("fetch", fetch);
  render();
  cleanup = hooks.effect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(render()).toContain('data-running="true"');
  expect(render()).toContain("Worker running");
  await vi.advanceTimersByTimeAsync(2000);
  expect(render()).toContain('data-running="false"');
  expect(render()).toContain("Waiting for next scheduled run");
  await vi.advanceTimersByTimeAsync(14999);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(render()).toContain('data-running="false"');
  expect(render()).toContain("Worker status unavailable");
  await vi.advanceTimersByTimeAsync(30000);
  expect(render()).toContain('data-running="true"');
  expect(render()).toContain("Worker running");
  await vi.advanceTimersByTimeAsync(2000);
  expect(render()).toContain('data-running="false"');
  expect(render()).toContain("Waiting for next scheduled run");
});

test.each([
  () => Response.json({ state: "running", activeCycle: true }, { status: 503 }),
  () => Response.json({ state: "invalid" }),
  () => new Response("<html>Login</html>"),
])("failed or invalid status responses stop motion", async (response) => {
  hooks.activity = { state: "running" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
  render();
  cleanup = hooks.effect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(render()).toContain('data-running="false"');
  expect(render()).toContain("Worker status unavailable");
});

test("a stalled request times out and unmount cancels polling", async () => {
  hooks.activity = { state: "running" };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, { signal }: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ),
  );
  render();
  cleanup = hooks.effect!();
  await vi.advanceTimersByTimeAsync(5000);
  expect(render()).toContain('data-running="false"');
  expect(render()).toContain("Worker status unavailable");
  cleanup();
  cleanup = undefined;
  expect(vi.getTimerCount()).toBe(0);
});

test("a response arriving after unmount cannot restart motion", async () => {
  let respond: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    ),
  );
  render();
  cleanup = hooks.effect!();
  cleanup();
  cleanup = undefined;
  respond!(Response.json({ state: "running", activeCycle: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(render()).toContain('data-running="false"');
  expect(vi.getTimerCount()).toBe(0);
});

test("an idle worker pauses requests while hidden and checks immediately when visible", async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(Response.json({ state: "running" })),
  );
  vi.stubGlobal("fetch", fetch);
  render();
  cleanup = hooks.effect!();
  await vi.advanceTimersByTimeAsync(0);
  expect(render()).toContain("Waiting for next scheduled run");
  page.setHidden(true);
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetch).toHaveBeenCalledTimes(1);
  page.setHidden(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(2);
});
