// debounce.js: run an action once a burst of requests has gone quiet.
//
// The page saves the session after every change, but a drag or a run of key
// presses is many changes; the backend should see one save-session per burst.
// The timers are injected so a suite can drive
// them without waiting.

/**
 * @typedef {{setTimeout: (fn: () => void, ms: number) => any,
 *   clearTimeout: (handle: any) => void}} Timers
 */

/**
 * A debouncer for `action`: `schedule()` (re)starts a `delayMs` quiet period
 * after which `action` runs once; `flush()` runs a pending action now;
 * `cancel()` drops it; `pending()` says whether one is waiting.
 * @param {() => void} action
 * @param {number} delayMs
 * @param {Timers} timers
 */
export function debounce(action, delayMs, timers) {
  let handle = null;

  function fire() {
    handle = null;
    action();
  }

  return {
    schedule() {
      if (handle !== null) {
        timers.clearTimeout(handle);
      }
      handle = timers.setTimeout(fire, delayMs);
    },
    flush() {
      if (handle !== null) {
        timers.clearTimeout(handle);
        fire();
      }
    },
    cancel() {
      if (handle !== null) {
        timers.clearTimeout(handle);
        handle = null;
      }
    },
    pending: () => handle !== null,
  };
}
