import { useEffect, useState } from "react";
import styles from "../styles/dashboard.module.css";

type Activity = {
  state: "checking" | "running" | "stopped" | "unavailable";
  cutoff?: number;
};

function RunCountdown({ cutoff }: { cutoff: number }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((cutoff - now) / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <p className={styles.runCountdown} role="timer">
      Run time left {time}
    </p>
  );
}

export default function SyncActivity({
  enabled = true,
}: {
  enabled?: boolean;
}) {
  const [activity, setActivity] = useState<Activity>({
    state: "checking",
  });

  useEffect(() => {
    let disposed = false;
    let controller: AbortController;
    let nextCheck: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    async function check() {
      controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(
          `/app/sync-status${window.location.search}`,
          {
            signal: controller.signal,
            cache: "no-store",
            headers: { Accept: "application/json" },
          },
        );
        if (!response.ok) throw new Error("Status unavailable");
        const result = await response.json();
        if (!result || !["running", "stopped"].includes(result.state))
          throw new Error("Invalid sync status");
        if (!disposed)
          setActivity({
            state: result.state,
            cutoff:
              result.state === "running" && Number.isFinite(result.remainingMs)
                ? performance.now() + result.remainingMs
                : undefined,
          });
      } catch {
        if (!disposed) setActivity({ state: "unavailable" });
      } finally {
        clearTimeout(timeout);
        if (!disposed) nextCheck = setTimeout(check, 2000);
      }
    }
    void check();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timeout);
      clearTimeout(nextCheck);
    };
  }, []);

  const running = activity.state === "running";
  const label = {
    checking: "Checking worker status…",
    running: "Worker running · Shopify ↔ Odoo",
    stopped: enabled
      ? "Worker stopped · Waiting for next scheduled run"
      : "Worker stopped",
    unavailable: "Worker status unavailable",
  }[activity.state];

  return (
    <div>
      <div
        className={styles.syncActivity}
        data-running={running}
        role="status"
        aria-live="polite"
        aria-label="Sync activity"
      >
        <svg
          className={styles.syncIcon}
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 7a9 9 0 0 0-15-2L2 8m0-5v5h5M4 17a9 9 0 0 0 15 2l3-3m0 5v-5h-5" />
        </svg>
        <span>{label}</span>
      </div>
      {enabled && running && activity.cutoff !== undefined && (
        <RunCountdown cutoff={activity.cutoff} />
      )}
    </div>
  );
}
