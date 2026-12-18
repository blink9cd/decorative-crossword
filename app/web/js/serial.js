// serial.js: one backend call at a time.
//
// The shell answers a second backend action `busy` while one runs, so an
// autosave landing during a bank lookup would be refused. Every backend call
// the page makes goes through one queue instead: each starts when the one
// before it has settled, whichever way it settled.
//
// A call made through `guarded` may be withdrawn while it waits, so one press
// of Stop ends a run still queued: when its turn comes with `signal.aborted`
// set, it is never made, and it rejects as a `canceled` BridgeError whose
// detail is NOT_STARTED. Otherwise `onPost` runs just before the call is
// made, so its maker knows the shell now has it.

import { BridgeError, NOT_STARTED } from "./bridge.js";

/**
 * @typedef {{signal?: {aborted: boolean}, onPost?: () => void}} QueueOptions
 */

/**
 * `call` wrapped so that calls run one after another, in the order made. The
 * wrapper's `guarded(options, ...args)` queues a call that may be withdrawn.
 * @template {unknown[]} A
 * @template R
 * @param {(...args: A) => Promise<R>} call
 * @returns {((...args: A) => Promise<R>) &
 *   {guarded: (options: QueueOptions, ...args: A) => Promise<R>}}
 */
export function serial(call) {
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();

  /**
   * @param {QueueOptions} options
   * @param {A} args
   */
  function enqueue(options, args) {
    const next = tail.then(() => {
      if (options.signal?.aborted) {
        throw new BridgeError("canceled", NOT_STARTED);
      }
      options.onPost?.();
      return call(...args);
    });
    tail = next.catch(() => undefined);
    return next;
  }

  /** @param {A} args */
  const queued = (...args) => enqueue({}, args);
  return Object.assign(queued, {
    /** @param {QueueOptions} options @param {A} args */
    guarded: (options, ...args) => enqueue(options, args),
  });
}
