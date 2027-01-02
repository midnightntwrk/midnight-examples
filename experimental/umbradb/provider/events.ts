import type {
  ContractEvent,
  ContractEventCursor,
  ContractEventFilterBase,
  ContractEventQueryFilter,
  ContractEventsPage,
  ContractEventSubscriptionFilter,
  PublicDataProvider,
} from "@midnightntwrk/midnight-js-types";
import { Observable } from "rxjs";

import { notImplemented, UmbraDBProviderError } from "./errors.js";
import { plainHex, toWire32 } from "./hex.js";
import { sleep, Stopped } from "./poll.js";
import { maxIdAt, packPosition, unpackPosition } from "./positions.js";
import { EVENT_TYPES, EVENTS_ROUTE_LIMIT, type EventRow, type EventsRequest, type Routes } from "./routes.js";

export type EventsContext = {
  readonly routes: Routes;
  readonly pageSize: number;
  readonly pollIntervalMs: number;
};

/**
 * Where a walk of the events route stands: the cursor to continue from (null once the walk read the last page), and
 * the height its first page was read at.
 */
type WalkPoint = { readonly cursor: string | null; readonly snapshotHeight: number };

/** Checks a filter before any request, as midnight-js's own provider does. */
const checkFilter = (filter: ContractEventFilterBase): void => {
  toWire32(filter.contractAddress, "contractAddress");
  if (filter.types !== undefined) {
    if (filter.types.length === 0) {
      throw new UmbraDBProviderError("types: [] matches nothing; omit types to match every event type");
    }
    for (const type of filter.types) {
      if (!EVENT_TYPES.includes(type)) throw new UmbraDBProviderError(`unknown contract event type ${JSON.stringify(type)}`);
    }
    if (new Set(filter.types).size !== filter.types.length) {
      throw new UmbraDBProviderError("types lists an event type more than once");
    }
  }
  if (filter.fieldPrefixes !== undefined && filter.fieldPrefixes.length > 0) {
    throw notImplemented("fieldPrefixes", "filter the events in the dApp");
  }
};

const checkCount = (value: number | undefined, name: string, min: number): void => {
  if (value !== undefined && !(Number.isSafeInteger(value) && value >= min)) {
    throw new UmbraDBProviderError(`${name} must be an integer of at least ${min}, got ${String(value)}`);
  }
};

const toContractEvent = (row: EventRow, contractAddress: string, maxId: number): ContractEvent => {
  if (row.fields === null) {
    throw new UmbraDBProviderError(
      `the ${row.eventType} event at height ${row.height}, log index ${row.logIndex} could not be decoded by the server ` +
        `(fieldsError ${row.fieldsError ?? "not given"}); decoding it in the provider is not implemented`,
    );
  }
  const base = {
    id: packPosition(row.height, row.logIndex, "logIndex"),
    maxId,
    payloadVersion: row.version,
    protocolVersion: row.protocolVersion,
    contractAddress,
    transactionId: packPosition(row.height, row.txIndex, "txIndex"),
    // UmbraDB's bytes, not the official indexer's, which no midnight-js code reads: the logged value's atom. "" when
    // UmbraDB gave none (null); an all-zero value's atom is empty too.
    raw: row.data ?? "",
  };
  // The field names and kinds were checked against the event type where the answer was read.
  return { ...base, ...row.fields, eventType: row.eventType } as ContractEvent;
};

/**
 * Reads up to `count` events, from the start of a filter or from a walk point, a page of at most the route's limit
 * at a time. Ends early at the last page. Gives the point after the last event read; a point at the end sends nothing.
 */
const readEvents = async (
  routes: Routes,
  filter: ContractEventQueryFilter,
  from: WalkPoint | undefined,
  count: number,
): Promise<{ readonly rows: EventRow[]; readonly next: WalkPoint | undefined; readonly snapshotHeight: number | undefined }> => {
  const rows: EventRow[] = [];
  let point = from;
  let snapshotHeight = from?.snapshotHeight;
  while (rows.length < count && point?.cursor !== null) {
    const limit = Math.min(EVENTS_ROUTE_LIMIT, count - rows.length);
    const request: EventsRequest =
      point === undefined
        ? { address: filter.contractAddress, types: filter.types, fromHeight: filter.fromBlock, toHeight: filter.toBlock, limit }
        : { address: filter.contractAddress, cursor: point.cursor, limit };
    const answer = await routes.events(request);
    if (answer.unresolvedSites > 0) {
      // A site the server could not read may hold an event of the filter: giving the page would hide a gap.
      throw new UmbraDBProviderError(
        `the server could not read ${answer.unresolvedSites} log site(s) of contract ${plainHex(filter.contractAddress)} in the positions of this page ` +
          "(it runs the development-only fast log reader), so events may be missing; read events from a server that runs the full log reader",
      );
    }
    snapshotHeight ??= answer.readHeight;
    rows.push(...answer.events);
    point = { cursor: answer.nextCursor, snapshotHeight };
  }
  return { rows, next: point, snapshotHeight };
};

/**
 * The events of one transaction, by its hash: the transaction route gives where it is, the events route the rest. Every
 * event of the result carries one bound, the height the first events request was read at; a hash no stored transaction
 * in the filter's heights has sends no events request.
 */
const transactionEvents = async (routes: Routes, filter: ContractEventQueryFilter, transactionHash: string): Promise<ContractEvent[]> => {
  const located = await routes.transaction(transactionHash);
  const found: EventRow[] = [];
  let boundHeight: number | undefined;
  for (const row of located) {
    if (filter.fromBlock !== undefined && row.height < filter.fromBlock) continue;
    if (filter.toBlock !== undefined && row.height > filter.toBlock) continue;
    const atHeight = { ...filter, fromBlock: row.height, toBlock: row.height };
    const { rows, snapshotHeight } = await readEvents(routes, atHeight, undefined, Number.POSITIVE_INFINITY);
    boundHeight ??= snapshotHeight;
    for (const event of rows) if (event.txIndex === row.txIndex) found.push(event);
  }
  if (boundHeight === undefined) return [];
  const maxId = maxIdAt(boundHeight);
  const address = plainHex(filter.contractAddress);
  return found.map((event) => toContractEvent(event, address, maxId));
};

const filterKey = (filter: ContractEventQueryFilter, limit: number, offset: number): string =>
  JSON.stringify([
    plainHex(filter.contractAddress),
    filter.types ?? null,
    filter.fromBlock ?? null,
    filter.toBlock ?? null,
    limit,
    offset,
  ]);

/** The most walk points kept; each is a few dozen bytes, and only the latest of a walk is ever used. */
const WALK_POINTS_KEPT = 64;

/**
 * `queryContractEvents` over the events route's cursor. An `offset` is served by walking the cursor from the filter's
 * start; the point that ended each page served is kept, keyed by the filter, `limit` and the offset reached, so a walk
 * by growing `offset` costs one request per page and stays on the snapshot of its first page.
 */
export class EventsReader {
  readonly #context: EventsContext;
  readonly #points = new Map<string, WalkPoint>();

  constructor(context: EventsContext) {
    this.#context = context;
  }

  #remember(key: string, point: WalkPoint): void {
    this.#points.delete(key);
    this.#points.set(key, point);
    if (this.#points.size > WALK_POINTS_KEPT) this.#points.delete(this.#points.keys().next().value as string);
  }

  async query(filter: ContractEventQueryFilter, page: ContractEventsPage | undefined): Promise<ContractEvent[]> {
    checkFilter(filter);
    checkCount(page?.limit, "page.limit", 1);
    checkCount(page?.offset, "page.offset", 0);
    checkCount(filter.fromBlock, "fromBlock", 0);
    checkCount(filter.toBlock, "toBlock", 0);
    const limit = page?.limit ?? this.#context.pageSize;
    const offset = page?.offset ?? 0;
    const { routes } = this.#context;

    if (filter.transactionHash !== undefined) {
      const all = await transactionEvents(routes, filter, filter.transactionHash);
      return all.slice(offset, offset + limit);
    }

    const key = filterKey(filter, limit, offset);
    let from = offset === 0 ? undefined : this.#points.get(key);
    if (offset > 0 && from === undefined) {
      const skipped = await readEvents(routes, filter, undefined, offset);
      if (skipped.rows.length < offset) return [];
      from = skipped.next;
    }
    const { rows, next, snapshotHeight } = await readEvents(routes, filter, from, limit);
    if (next !== undefined && rows.length === limit) this.#remember(filterKey(filter, limit, offset + limit), next);
    if (snapshotHeight === undefined) return [];
    const maxId = maxIdAt(snapshotHeight);
    const address = plainHex(filter.contractAddress);
    return rows.map((row) => toContractEvent(row, address, maxId));
  }

  /** Every event of a filter, in id order, on the snapshot of the first page, paging by the route's cursor. */
  async *all(filter: ContractEventQueryFilter): AsyncGenerator<ContractEvent> {
    checkFilter(filter);
    const { routes, pageSize } = this.#context;
    if (filter.transactionHash !== undefined) {
      yield* await transactionEvents(routes, filter, filter.transactionHash);
      return;
    }
    const address = plainHex(filter.contractAddress);
    let from: WalkPoint | undefined;
    do {
      const { rows, next, snapshotHeight } = await readEvents(routes, filter, from, pageSize);
      if (snapshotHeight === undefined) return;
      for (const row of rows) yield toContractEvent(row, address, maxIdAt(snapshotHeight));
      from = next;
    } while (from?.cursor !== null);
  }

  /**
   * Events from a start position, then live. Each poll reads from the height the previous pass was read at, and gives
   * only the events above it: every event at or below a pass's height was in that pass, and UmbraDB stores finalized
   * blocks only, so nothing is skipped or given twice.
   */
  observe(filter: ContractEventSubscriptionFilter, opts?: { startAt?: ContractEventCursor }): Observable<ContractEvent> {
    return new Observable<ContractEvent>((subscriber) => {
      const controller = new AbortController();
      const { routes, pageSize, pollIntervalMs } = this.#context;
      void (async () => {
        checkFilter(filter);
        checkCount(filter.toBlock, "toBlock", 0);
        if (filter.transactionHash !== undefined) {
          throw notImplemented("transactionHash in contractEventsObservable", "read the transaction's events with queryContractEvents");
        }
        const startAt = opts?.startAt;
        let minId = 0;
        let fromHeight = 0;
        if (startAt !== undefined && "fromId" in startAt) {
          fromHeight = unpackPosition(startAt.fromId).height;
          minId = startAt.fromId;
        } else if (startAt !== undefined) {
          checkCount(startAt.fromBlock, "startAt.fromBlock", 0);
          fromHeight = startAt.fromBlock;
        }
        const address = plainHex(filter.contractAddress);
        let above = -1;
        for (;;) {
          const pass = { contractAddress: filter.contractAddress, types: filter.types, fromBlock: fromHeight };
          let from: WalkPoint | undefined;
          let snapshotHeight: number | undefined;
          do {
            // A start above the server's head reads an empty page: nothing to give yet.
            const read = await readEvents(routes, pass, from, pageSize);
            if (controller.signal.aborted) return;
            snapshotHeight ??= read.snapshotHeight;
            const maxId = maxIdAt(snapshotHeight ?? 0);
            for (const row of read.rows) {
              if (row.height <= above) continue;
              if (filter.toBlock !== undefined && row.height > filter.toBlock) continue;
              const event = toContractEvent(row, address, maxId);
              if (event.id >= minId) subscriber.next(event);
            }
            from = read.next;
          } while (from?.cursor !== null);
          if (snapshotHeight !== undefined) {
            above = Math.max(above, snapshotHeight);
            fromHeight = Math.max(fromHeight, snapshotHeight);
          }
          if (filter.toBlock !== undefined && above >= filter.toBlock) {
            subscriber.complete();
            return;
          }
          await sleep(pollIntervalMs, controller.signal);
        }
      })().catch((error: unknown) => {
        if (!(error instanceof Stopped) && !controller.signal.aborted) subscriber.error(error);
      });
      return () => controller.abort();
    });
  }
}

/**
 * Iterates every event a filter matches, in id order, without an import from midnight-js's indexer package. On this
 * provider it walks the events route's cursor; on any other provider it pages by `offset` and stops at the first
 * page's `maxId`, as midnight-js's own helper does.
 */
export async function* getAllContractEvents(
  provider: Pick<PublicDataProvider, "queryContractEvents"> & { allContractEvents?: (filter: ContractEventQueryFilter) => AsyncIterable<ContractEvent> },
  filter: ContractEventQueryFilter,
): AsyncGenerator<ContractEvent> {
  if (provider.allContractEvents !== undefined) {
    yield* provider.allContractEvents(filter);
    return;
  }
  const limit = 100;
  let offset = 0;
  let tip: number | undefined;
  for (;;) {
    const page = await provider.queryContractEvents(filter, { limit, offset });
    if (page.length === 0) return;
    tip ??= page[0]?.maxId;
    for (const event of page) {
      if (tip !== undefined && event.id > tip) return;
      yield event;
    }
    if (page.length < limit) return;
    offset += limit;
  }
}
