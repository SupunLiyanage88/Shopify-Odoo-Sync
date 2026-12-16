import "./shopify-fake";
import { expect, test, vi } from "vitest";
import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../app/shopify.server";
import db from "../app/db.server";
import { loader } from "../app/routes/app.sync-status";
import { startSyncWorker } from "../app/sync/worker.server";
import { shop } from "./fixtures";

const args = {
  request: new Request("https://app.example.com/app/sync-status"),
  params: {},
  context: {},
} as LoaderFunctionArgs;

test("activity follows a worker heartbeat and stops when it ends or expires", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  await db.workerLease.create({
    data: {
      id: "worker:test",
      owner: "test",
      expiresAt: new Date(Date.now() + 15000),
    },
  });
  const active = await loader(args);
  expect(active.headers.get("Cache-Control")).toBe("no-store");
  expect(await active.json()).toEqual({ state: "running" });
  for (const expiresAt of [new Date(0), new Date(Date.now() - 1)]) {
    await db.workerLease.update({
      where: { id: "worker:test" },
      data: { expiresAt },
    });
    expect(await (await loader(args)).json()).toEqual({
      state: "stopped",
    });
  }
  await db.workerLease.deleteMany();
  expect(await (await loader(args)).json()).toMatchObject({ state: "stopped" });
});

test("worker stays online between cycles with sync disabled, then stops on shutdown", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const stop = await startSyncWorker();
  try {
    expect(
      (
        await db.workerLease.findUniqueOrThrow({ where: { id: "sync" } })
      ).expiresAt.getTime(),
    ).toBe(0);
    expect(await (await loader(args)).json()).toEqual({ state: "running" });
  } finally {
    await stop();
  }
  expect(await (await loader(args)).json()).toEqual({ state: "stopped" });
});

test("another live worker keeps activity running after a worker expires", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  await db.workerLease.createMany({
    data: [
      { id: "worker:old", owner: "old", expiresAt: new Date(0) },
      {
        id: "worker:live",
        owner: "live",
        expiresAt: new Date(Date.now() + 15000),
      },
    ],
  });
  expect(await (await loader(args)).json()).toEqual({ state: "running" });
});

test("a scheduled run exposes its active cycle and actual cutoff until the lease is released", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const deadlineAt = new Date(Date.now() + 600_000);
  await db.workerLease.create({
    data: { id: "worker:online", owner: "online", expiresAt: deadlineAt },
  });
  await db.workerLease.create({
    data: {
      id: "sync",
      owner: "scheduled",
      expiresAt: new Date(Date.now() + 90_000),
      deadlineAt,
    },
  });
  expect(await (await loader(args)).json()).toMatchObject({
    state: "running",
    activeCycle: true,
    deadlineAt: deadlineAt.toISOString(),
  });
  await db.workerLease.update({
    where: { id: "sync" },
    data: { expiresAt: new Date(0) },
  });
  expect(await (await loader(args)).json()).toEqual({ state: "running" });
});

test("status requires authentication and the configured shop", async () => {
  vi.mocked(authenticate.admin).mockRejectedValue(
    new Response(null, { status: 401 }),
  );
  await expect(loader(args)).rejects.toMatchObject({ status: 401 });
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop: "other.myshopify.com" },
  } as never);
  await expect(loader(args)).rejects.toThrow("different Shopify store");
});
