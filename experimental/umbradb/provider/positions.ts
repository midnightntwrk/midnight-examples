import { UmbraDBProviderError } from "./errors.js";

// midnight-js wants an event's `id` and `transactionId`, and a record's `indexerId`, as one number. A position is a
// block height and an index within the block (a log index for events, a transaction index for transactions), packed
// below 2^53 so the number stays exact: height · 2^21 + index. Packed ids grow in chain order, and since a block's log
// index numbers its log sites in emission order, (height, log index) alone orders a contract's events.

export const HEIGHT_LIMIT = 2 ** 32;
export const INDEX_LIMIT = 2 ** 21;

export type Position = { readonly height: number; readonly index: number };

const requireBelow = (value: number, limit: number, what: string, bound: string): void => {
  if (!Number.isInteger(value) || value < 0 || value >= limit) {
    throw new UmbraDBProviderError(`${what} ${value} cannot be packed into a position: it must be an integer from 0 to below ${bound}`);
  }
};

export const packPosition = (height: number, index: number, indexName: "logIndex" | "txIndex"): number => {
  requireBelow(height, HEIGHT_LIMIT, "height", "2^32");
  requireBelow(index, INDEX_LIMIT, indexName, "2^21");
  return height * INDEX_LIMIT + index;
};

export const unpackPosition = (id: number): Position => {
  if (!Number.isSafeInteger(id) || id < 0) {
    throw new UmbraDBProviderError(`id ${id} is not a packed position: it must be an integer from 0 to below 2^53`);
  }
  return { height: Math.floor(id / INDEX_LIMIT), index: id % INDEX_LIMIT };
};

/**
 * The highest id any event at or below `readHeight` can have. Every event of an answer read at that height carries
 * it, so a reader that stops at the first id above the first page's `maxId` stays on that answer's snapshot.
 */
export const maxIdAt = (readHeight: number): number => {
  requireBelow(readHeight, HEIGHT_LIMIT, "height", "2^32");
  return (readHeight + 1) * INDEX_LIMIT - 1;
};
