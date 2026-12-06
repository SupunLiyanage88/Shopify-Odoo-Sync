import { AsyncLocalStorage } from "node:async_hooks";
import { SyncError } from "./jobs.server";
const deadline = new AsyncLocalStorage<number>();
export class ExecutionDeadlineError extends SyncError {
  constructor() {
    super(
      "Scheduled processing time limit reached. Remaining jobs will resume next cycle.",
      true,
      false,
      true,
    );
  }
}
export function withExecutionDeadline<T>(
  end: number,
  work: () => Promise<T>,
): Promise<T> {
  return deadline.run(end, work);
}
export function executionDeadline() {
  return deadline.getStore();
}
export function assertExecutionTime(): void {
  const end = executionDeadline();
  if (end !== undefined && Date.now() >= end)
    throw new ExecutionDeadlineError();
}
