// SPDX-License-Identifier: Apache-2.0

/**
 * A queue: what goes through one runs one at a time, in order.
 *
 * `chrome.storage` has no transactions. Every change here is read, modify, write, and two that
 * overlap each write what they read, so the later one erases the earlier: three tabs filled at
 * once left one application in the tracker. The worker is the only writer, so a queue in its
 * memory is enough. A failure is the caller's to handle and never blocks what waits behind it.
 *
 * A queued function must not call another one of the same queue: it would wait for itself.
 */
export function serial() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn);
    tail = run.catch(() => {});
    return run;
  };
}
