import { InvalidArgumentError } from "@midnightntwrk/midnight-js-protocol/errors";
import type { WatchOptions } from "@midnightntwrk/midnight-js-types";
import { type WatchOperation, WatchTimeoutError } from "@midnightntwrk/midnight-js-types/errors";

/** The largest delay a timer can hold. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** Thrown into a wait that was stopped from outside: an unsubscribe, or the bound of a watch. */
export class Stopped extends Error {
  override readonly name = "Stopped";
}

/** Resolves after `ms`, or rejects with {@link Stopped} as soon as `signal` aborts. */
export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Stopped());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Validates `maxWaitMs` as midnight-js documents it: before any promise is returned. */
export const validMaxWaitMs = (options: WatchOptions | undefined): number | undefined => {
  const maxWaitMs = options?.maxWaitMs;
  if (maxWaitMs !== undefined && !(Number.isInteger(maxWaitMs) && maxWaitMs > 0 && maxWaitMs <= MAX_TIMER_DELAY_MS)) {
    throw new InvalidArgumentError(`maxWaitMs must be a positive integer no larger than ${MAX_TIMER_DELAY_MS}, got ${String(maxWaitMs)}`);
  }
  return maxWaitMs;
};

/**
 * Runs `attempt` every `intervalMs` until it gives a value. With `maxWaitMs`, the wait rejects with midnight-js's
 * `WatchTimeoutError` when the bound elapses, and polling stops. A failing attempt ends the wait with its error.
 */
export const pollUntil = <T>(
  attempt: (signal: AbortSignal) => Promise<T | undefined>,
  intervalMs: number,
  bound: { readonly operation: WatchOperation; readonly target: string; readonly maxWaitMs: number | undefined },
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (settle: () => void): void => {
      if (controller.signal.aborted) return;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      settle();
    };
    if (bound.maxWaitMs !== undefined) {
      const maxWaitMs = bound.maxWaitMs;
      timer = setTimeout(() => finish(() => reject(new WatchTimeoutError(bound.operation, bound.target, maxWaitMs))), maxWaitMs);
    }
    void (async () => {
      try {
        for (;;) {
          const value = await attempt(controller.signal);
          if (controller.signal.aborted) return;
          if (value !== undefined) {
            finish(() => resolve(value));
            return;
          }
          await sleep(intervalMs, controller.signal);
        }
      } catch (error) {
        if (error instanceof Stopped) return;
        finish(() => reject(error));
      }
    })();
  });
