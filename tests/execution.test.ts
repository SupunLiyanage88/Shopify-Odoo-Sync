import { expect, test } from "vitest";
import {
  assertExecutionTime,
  withExecutionDeadline,
} from "../app/sync/execution.server";
test("expired invocation stops before another external request can be sent", async () => {
  await expect(
    withExecutionDeadline(Date.now() - 1, async () => assertExecutionTime()),
  ).rejects.toMatchObject({ transient: true, rejected: true });
});
test("separate requests do not inherit another invocation deadline", async () => {
  await withExecutionDeadline(Date.now() - 1, async () => {});
  expect(() => assertExecutionTime()).not.toThrow();
});
