// Rate-limited laser pointer sender (presenter) and stale-pointer watchdog (viewer).
//
// IoT Core bills every delivered message, so moves are capped at one message per
// intervalMs. While the pointer is still, a keepalive repeats the last position so
// viewers can hide the dot when messages stop (pointer messages use QoS 0 and may be lost).

export const SEND_INTERVAL_MS = 100;
export const KEEPALIVE_MS = 1000;
export const VIEWER_TIMEOUT_MS = 2500;

export function createPointerSender(publish, { intervalMs = SEND_INTERVAL_MS, keepaliveMs = KEEPALIVE_MS } = {}) {
  let pending = null;
  let last = null;
  let lastSentAt = 0;
  let flushTimer = null;
  let keepaliveTimer = null;

  function send(position) {
    last = position;
    lastSentAt = Date.now();
    publish(position);
    clearTimeout(keepaliveTimer);
    keepaliveTimer = position.on ? setTimeout(() => send(last), keepaliveMs) : null;
  }

  function flush() {
    flushTimer = null;
    if (pending) {
      const position = pending;
      pending = null;
      send(position);
    }
  }

  return {
    // Moves are coalesced: only the latest position inside each interval is sent
    move(position) {
      pending = position;
      if (flushTimer) return;
      const wait = Math.max(0, intervalMs - (Date.now() - lastSentAt));
      flushTimer = setTimeout(flush, wait);
    },
    // Turning the pointer off is sent immediately and cancels anything queued
    hide() {
      clearTimeout(flushTimer);
      flushTimer = null;
      pending = null;
      if (last?.on) send({ x: 0, y: 0, on: false });
    },
    stop() {
      clearTimeout(flushTimer);
      clearTimeout(keepaliveTimer);
      flushTimer = null;
      keepaliveTimer = null;
      pending = null;
    },
  };
}

// Calls onStale when no pointer update arrives within timeoutMs
export function createPointerWatchdog(onStale, timeoutMs = VIEWER_TIMEOUT_MS) {
  let timer = null;
  return {
    seen(position) {
      clearTimeout(timer);
      timer = position.on ? setTimeout(onStale, timeoutMs) : null;
    },
  };
}
