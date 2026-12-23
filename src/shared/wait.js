// SPDX-License-Identifier: Apache-2.0

/**
 * How long until the next free analysis, in words: "23 h 05", or "12 min" under an hour. One
 * copy for every surface: the free window became a day, and "1380 min" reads as nonsense.
 */
export function waitLabel(seconds) {
  const minutes = Math.max(1, Math.ceil(Math.max(0, Number(seconds) || 0) / 60));
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
}
