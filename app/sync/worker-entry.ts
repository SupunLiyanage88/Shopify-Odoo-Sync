import { startSyncWorker } from "./worker.server";
import { publicError } from "./jobs.server";
try {
  const stop = await startSyncWorker();
  console.info(
    "Inventory worker running. Sync stays disabled until enabled in the app.",
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      void stop().then(() => process.exit(0));
    });
} catch (error) {
  console.error(publicError(error));
  process.exitCode = 1;
}
