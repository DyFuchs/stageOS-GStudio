/**
 * STAGE//OS — Unified Module & Modal Lifecycle Manager
 *
 * Prevents memory leaks and duplicate global listeners/timers across SPA
 * re-renders by binding every window/document listener, interval, timeout, and
 * teardown callback to a single AbortController scope.
 */

export function createLifecycleScope(name = "scope") {
  let controller = new AbortController();
  const intervals = new Set();
  const timeouts = new Set();
  const cleanups = new Set();
  let listenerCount = 0;

  function on(target, event, handler, options = {}) {
    if (!target || typeof target.addEventListener !== "function" || typeof handler !== "function") {
      return () => {};
    }
    const opts = typeof options === "boolean"
      ? { capture: options, signal: controller.signal }
      : { ...options, signal: controller.signal };
    target.addEventListener(event, handler, opts);
    listenerCount++;
    return () => {
      try {
        target.removeEventListener(event, handler, opts);
      } catch (_) {}
      listenerCount = Math.max(0, listenerCount - 1);
    };
  }

  function setScopedInterval(fn, ms) {
    const id = globalThis.setInterval(fn, ms);
    intervals.add(id);
    return id;
  }

  function setScopedTimeout(fn, ms) {
    const id = globalThis.setTimeout(() => {
      timeouts.delete(id);
      fn();
    }, ms);
    timeouts.add(id);
    return id;
  }

  function addCleanup(fn) {
    if (typeof fn === "function") cleanups.add(fn);
  }

  function dispose() {
    try {
      controller.abort();
    } catch (_) {}
    for (const id of intervals) globalThis.clearInterval(id);
    intervals.clear();
    for (const id of timeouts) globalThis.clearTimeout(id);
    timeouts.clear();
    for (const fn of cleanups) {
      try { fn(); } catch (_) {}
    }
    cleanups.clear();
    listenerCount = 0;
    controller = new AbortController();
  }

  function stats() {
    return {
      name,
      listeners: listenerCount,
      intervals: intervals.size,
      timeouts: timeouts.size,
      cleanups: cleanups.size
    };
  }

  return {
    name,
    get signal() {
      return controller.signal;
    },
    on,
    setInterval: setScopedInterval,
    setTimeout: setScopedTimeout,
    addCleanup,
    dispose,
    stats
  };
}

export const moduleLifecycle = createLifecycleScope("active-module");
export const modalLifecycle = createLifecycleScope("active-modal");
