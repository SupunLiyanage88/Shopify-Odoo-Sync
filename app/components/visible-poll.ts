export function pollWhileVisible<T>({
  request,
  onSuccess,
  onError,
  timeout,
  retryAfter,
}: {
  request: (signal: AbortSignal) => Promise<T>;
  onSuccess: (value: T) => number;
  onError: () => void;
  timeout: number;
  retryAfter: number;
}) {
  let current: AbortController | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let requestTimeout: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    clearTimeout(scheduled);
    clearTimeout(requestTimeout);
    current?.abort();
    current = undefined;
  }

  async function check() {
    if (document.hidden) return;
    const controller = new AbortController();
    current = controller;
    requestTimeout = setTimeout(() => controller.abort(), timeout);
    let delay = retryAfter;
    try {
      const result = await request(controller.signal);
      if (current === controller && !controller.signal.aborted) {
        delay = onSuccess(result);
      }
    } catch {
      if (current === controller) onError();
    } finally {
      if (current === controller) {
        clearTimeout(requestTimeout);
        current = undefined;
        scheduled = setTimeout(check, delay);
      }
    }
  }

  function onVisibilityChange() {
    cancel();
    void check();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  void check();
  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    cancel();
  };
}
