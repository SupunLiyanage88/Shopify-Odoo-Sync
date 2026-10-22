import { expect, test, vi } from "vitest";
import { activate, paid } from "./fixtures";

test("fixture activation still queues its paid order when the test suite runs slowly", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(paid.paidAt.getTime() + 60_000));
    const job = await activate();
    expect(job).not.toBeNull();
    expect(job.orderId).toBe("101");
  } finally {
    vi.useRealTimers();
  }
});
