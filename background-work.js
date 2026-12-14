'use strict';

// One budget per canvas. Native work already in flight keeps its slot until
// settlement. Callers also validate the card/source before applying a result.
function createWorkBudget({ hidden, focused, now, threads, delay, cancel }) {
  const capacity = Math.min(6, Math.max(2, Math.floor(threads / 2)));
  let active = 0, timer, busyUntil = 0, epoch = 0;
  const queues = [[], [], []];

  function idleLimit(rank, overview) {
    const foreground = focused();
    const background = rank === 2 ? 1 : Math.max(1, capacity - 2);
    if (!overview || threads < 4) return foreground ? capacity : background;
    if (threads >= 16) return 8;
    // Keep the pending batches moving when Frame is visible alongside
    // another app. Leave more headroom when that app has keyboard focus.
    return foreground ? Math.min(6, capacity + 1) : Math.max(2, background);
  }

  function drain() {
    cancel(timer);
    timer = undefined;
    while (queues.some(queue => queue.length)) {
      const rank = queues.findIndex(queue => queue.length);
      // A burst of small local JPEGs can use more cores while the visible
      // canvas is idle. Keep the same hidden and gesture limits for all jobs.
      const limit = rank === 0 ? capacity : hidden() ? 0 : busyUntil > now() ? 1 :
        idleLimit(rank, queues[rank][0].overview);
      if (active >= limit) {
        if (busyUntil > now() && !hidden()) timer = delay(drain, busyUntil - now() + 1);
        return;
      }
      const job = queues[rank].shift();
      active++;
      Promise.resolve().then(() => job.epoch === epoch ? job.run() : undefined)
        .then(job.resolve, job.reject).finally(() => { active--; drain(); });
    }
  }

  return {
    run(run, rank = 1, { overview = false } = {}) {
      return new Promise((resolve, reject) => {
        queues[rank].push({ run, resolve, reject, epoch, overview });
        drain();
      });
    },
    interrupt(ms = 160) { busyUntil = now() + ms; },
    reset() {
      epoch++;
      for (const queue of queues) for (const job of queue.splice(0)) job.resolve();
      busyUntil = 0;
      drain();
    },
    drain,
    get epoch() { return epoch; },
    get busy() { return active >= capacity || busyUntil > now(); },
  };
}

if (typeof window !== 'undefined') {
  const budget = window.frameJobs = createWorkBudget({
    threads: navigator.hardwareConcurrency || 4, hidden: () => document.hidden,
    focused: () => document.hasFocus(), now: () => performance.now(),
    delay: setTimeout, cancel: clearTimeout,
  });
  document.addEventListener('visibilitychange', budget.drain);
  window.addEventListener('focus', budget.drain);
  window.addEventListener('wheel', () => budget.interrupt(), { passive: true, capture: true });
  window.addEventListener('pointermove', event => { if (event.buttons) budget.interrupt(); }, true);
}
