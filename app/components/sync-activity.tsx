import { useEffect, useState } from "react";
import styles from "../styles/dashboard.module.css";

type Activity = {
  state: "checking" | "running" | "stopped" | "unavailable";
};

export default function SyncActivity() {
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
        if (!disposed) setActivity(result);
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
    stopped: "Worker stopped",
    unavailable: "Worker status unavailable",
  }[activity.state];

  return (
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
  );
}
