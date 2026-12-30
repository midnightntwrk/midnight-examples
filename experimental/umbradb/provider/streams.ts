import type { ContractStateObservableConfig, PositionedRecord } from "@midnightntwrk/midnight-js-types";
import { Observable } from "rxjs";

import { UmbraDBProviderError } from "./errors.js";
import { sleep, Stopped } from "./poll.js";
import type { Routes, StateAnswer } from "./routes.js";

/** One recorded state of a contract, with the block that recorded it. */
export type RecordedState = { readonly answer: StateAnswer; readonly height: number; readonly hash: string };

export const replayRefusal = (config: ContractStateObservableConfig): UmbraDBProviderError =>
  new UmbraDBProviderError(
    `a replay of past contract states (${config.type}) is not implemented: this provider polls the state route and ` +
      `reads neither UmbraDB's state history nor its contract topics; start the stream with { type: 'latest' }`,
  );

/**
 * Every recorded state of a contract from the latest one on, by polling the state route at the head. The first value
 * is the latest state. When a poll finds the recorded height moved from E to R, the states recorded between them are
 * read back, one request each (the state at R − 1, then below the height that answer recorded, until E), and all are
 * given in height order.
 */
export const recordedStates = (
  routes: Routes,
  address: string,
  config: ContractStateObservableConfig,
  pollIntervalMs: number,
): Observable<RecordedState> =>
  new Observable<RecordedState>((subscriber) => {
    if (config.type !== "latest") {
      subscriber.error(replayRefusal(config));
      return undefined;
    }
    const controller = new AbortController();
    void (async () => {
      let emitted: number | undefined;
      for (;;) {
        const latest = await routes.state(address);
        if (controller.signal.aborted) return;
        if (latest !== "not-found" && latest !== "ahead" && (emitted === undefined || latest.state.height > emitted)) {
          const found: StateAnswer[] = [latest];
          if (emitted !== undefined) {
            let below = latest.state.height - 1;
            while (below > emitted) {
              const earlier = await routes.state(address, below);
              if (controller.signal.aborted) return;
              if (earlier === "not-found" || earlier === "ahead" || earlier.state.height <= emitted) break;
              found.push(earlier);
              below = earlier.state.height - 1;
            }
          }
          for (const answer of found.reverse()) {
            subscriber.next({ answer, height: answer.state.height, hash: answer.state.hash });
            emitted = answer.state.height;
          }
        }
        await sleep(pollIntervalMs, controller.signal);
      }
    })().catch((error: unknown) => {
      if (!(error instanceof Stopped) && !controller.signal.aborted) subscriber.error(error);
    });
    return () => controller.abort();
  });

/** Maps recorded states to positioned values, ending the stream with the error a value fails with. */
export const positioned = <T>(states: Observable<RecordedState>, toValue: (state: RecordedState) => T): Observable<PositionedRecord<T>> =>
  new Observable<PositionedRecord<T>>((subscriber) =>
    states.subscribe({
      next: (state) => {
        let value: T;
        try {
          value = toValue(state);
        } catch (error) {
          subscriber.error(error);
          return;
        }
        subscriber.next({ value, blockHeight: state.height, blockHash: state.hash });
      },
      error: (error: unknown) => subscriber.error(error),
      complete: () => subscriber.complete(),
    }),
  );
