// An in-process stand-in for an UmbraDB server's chain and contract routes (`/chain/…`, `/contracts/…`): the answer
// shapes the provider reads and the refusal codes the server serves, not the whole server. It is a `fetch`: no socket,
// no network. Every request is recorded.
//
// As on the server, only the head and the events route name the committed height read at in the body (`height`,
// `hash`); the block, transaction, state and deploy routes give it in response headers, which this stand-in does not
// send (the provider does not read them).
//
// The state route answers JSON, as older servers do, or with `stateForm` "bytes" the state's bytes with the two blocks
// in headers, as newer ones do. That form reads no ledger parameters: the parameters route gives them.
//
// Refusals are `{ error: { code, message } }`: a malformed parameter is 400 `invalid-request`; before any block,
// every route is 503 `no-committed-height`.

import type { Fetch } from "../provider/index.js";

export const V9 = 2_001_100;

export type Outcome = "success" | "partial" | "failure";
export type Segments = { segment: number; success: boolean }[] | null;

type Block = { height: number; hash: string; time: string; protocolVersion: number };
type Tx = { hash: string; height: number; txIndex: number; outcome: Outcome; segments: Segments };
type StateRow = { height: number; bytes: string };
type Deploy = { height: number; txIndex: number; txHash: string; outcome: Outcome };
export type MockEvent = {
  height: number;
  txIndex: number;
  logIndex: number;
  txHash: string;
  eventType: string;
  version?: number;
  fields: Record<string, unknown> | null;
  fieldsError?: string;
  /** The logged value's bytes; null when it is not one cell of one atom: `fields` is then null but for `Paused` and `Unpaused`, which have none. */
  data: string | null;
  /** The segment of the intent whose call logged it; answered as null when not set. */
  physicalSegment?: number | null;
  /** The entry point of the call that logged it; `mint` by default. */
  entryPoint?: string;
};

/** The refusals of the state route that are about the state itself, with their HTTP status. */
export const STATE_REFUSALS = {
  "ledger-8-state": [501, "the contract's state at the height was recorded under ledger 8, whose states this server does not load"],
  "state-too-large": [429, "the contract's state is larger than this server's maxStateBytes"],
} as const;
export type StateRefusal = keyof typeof STATE_REFUSALS;

const EVENT_TYPE_NAMES = [
  "ShieldedSpend",
  "ShieldedReceive",
  "ShieldedMint",
  "ShieldedBurn",
  "UnshieldedSpend",
  "UnshieldedReceive",
  "UnshieldedMint",
  "UnshieldedBurn",
  "Paused",
  "Unpaused",
  "Misc",
];

const hex = (bytes: Uint8Array): string => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
export const blockHash = (height: number, fork = 0): string => `0x${fork.toString(16).padStart(8, "0")}${"b".repeat(48)}${height.toString(16).padStart(8, "0")}`;
const HASH = /^0x[0-9a-f]{64}$/;

type Cursor = { a: string; t: string[] | null; f: number; to: number; last: [number, number, number]; snap: number };
const utf8Hex = (text: string): string => `0x${Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("")}`;
const encodeCursor = (c: Cursor): string => btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decodeCursor = (s: string): Cursor | undefined => {
  try {
    return JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/"))) as Cursor;
  } catch {
    return undefined;
  }
};

export class MockUmbraDB {
  readonly blocks: Block[] = [];
  readonly transactions: Tx[] = [];
  readonly states = new Map<string, StateRow[]>();
  /** Deploys, answered at logical segment 0: a deploy applies in the guaranteed segment. */
  readonly deploys = new Map<string, Deploy>();
  readonly events = new Map<string, MockEvent[]>();
  /** A contract's log sites the server could not read, by height: counted in `unresolvedSites`. */
  readonly unresolved = new Map<string, number[]>();
  /** A state read of these contracts is refused with the code, as the server refuses a state it cannot load. */
  readonly stateRefusals = new Map<string, StateRefusal>();
  /** Below this height the server holds no ledger parameters: a state read there is 404 `height-not-stored`. */
  parametersFrom = 0;
  /** The state route's form: JSON, or the state's bytes. */
  stateForm: "json" | "bytes" = "json";
  /** Every request, as `path?query`. */
  readonly requests: string[] = [];
  parameters: string;
  /** Protocol version given to blocks mined from now on. */
  protocolVersion = V9;
  /** Called after each answer is made, with the request as recorded: a test moves the head between requests here. */
  afterAnswer: ((request: string) => void) | undefined;

  constructor(parameters: Uint8Array, blocks = 1) {
    this.parameters = hex(parameters);
    this.mine(blocks);
  }

  get head(): number {
    return this.blocks.length - 1;
  }

  mine(count = 1): number {
    for (let i = 0; i < count; i += 1) {
      const height = this.blocks.length;
      this.blocks.push({
        height,
        hash: blockHash(height),
        time: new Date(Date.UTC(2026, 11, 14, 0, 0, height * 6)).toISOString(),
        protocolVersion: this.protocolVersion,
      });
    }
    return this.head;
  }

  addTransaction(tx: Tx): void {
    this.transactions.push(tx);
  }

  setState(address: string, height: number, bytes: Uint8Array): void {
    const rows = this.states.get(address) ?? [];
    rows.push({ height, bytes: hex(bytes) });
    rows.sort((x, y) => x.height - y.height);
    this.states.set(address, rows);
  }

  addDeploy(address: string, deploy: Deploy): void {
    this.deploys.set(address, deploy);
  }

  addEvent(address: string, event: MockEvent): void {
    const list = this.events.get(address) ?? [];
    list.push(event);
    list.sort((x, y) => x.height - y.height || x.txIndex - y.txIndex || x.logIndex - y.logIndex);
    this.events.set(address, list);
  }

  requestsTo(path: string): string[] {
    return this.requests.filter((r) => r.startsWith(path));
  }

  readonly fetch: Fetch = async (input) => {
    const url = new URL(input);
    const request = `${url.pathname}${url.search}`;
    this.requests.push(request);
    const response = this.#answer(url);
    this.afterAnswer?.(request);
    return response;
  };

  #answer(url: URL): Response {
    const q = url.searchParams;
    const answer = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
    const refuse = (status: number, code: string, message = code): Response => answer(status, { error: { code, message } });
    if (this.blocks.length === 0) return refuse(503, "no-committed-height");
    const head = this.blocks[this.head] as Block;
    const read = { height: String(head.height), hash: head.hash };
    const address = q.get("address");
    if (address !== null && !HASH.test(address)) return refuse(400, "invalid-request", "input.address: expected 32 bytes as 0x-prefixed lowercase hex");
    const heightParam = (name: string): number | undefined | "bad" => {
      const v = q.get(name);
      if (v === null) return undefined;
      return /^\d+$/.test(v) ? Number(v) : "bad";
    };

    switch (url.pathname) {
      case "/chain/head":
        return answer(200, { ...read, blockTime: head.time, protocolVersion: head.protocolVersion });

      case "/chain/block": {
        const h = heightParam("height");
        const byHash = q.get("hash");
        if ((h === undefined) === (byHash === null) || h === "bad") return refuse(400, "invalid-request");
        if (byHash !== null && !HASH.test(byHash)) return refuse(400, "invalid-request");
        if (h !== undefined && h > head.height) return refuse(400, "height-ahead");
        const block = h !== undefined ? this.blocks[h] : this.blocks.find((b) => b.hash === byHash);
        if (block === undefined) return refuse(404, "no-block");
        const transactions = this.transactions
          .filter((t) => t.height === block.height)
          .sort((x, y) => x.txIndex - y.txIndex)
          .map((t) => ({ hash: t.hash, txIndex: t.txIndex, kind: "regular", size: 100, outcome: t.outcome, segments: t.segments, identifiers: null }));
        return answer(200, {
          block: {
            height: String(block.height),
            hash: block.hash,
            parentHash: blockHash(Math.max(0, block.height - 1)),
            blockTime: block.time,
            protocolVersion: block.protocolVersion,
            transactions,
          },
        });
      }

      case "/chain/transaction": {
        const hash = q.get("hash");
        if (hash === null || !HASH.test(hash)) return refuse(400, "invalid-request");
        const rows = this.transactions
          .filter((t) => t.hash === hash && t.height <= head.height)
          .sort((x, y) => x.height - y.height || x.txIndex - y.txIndex)
          .map((t) => {
            const block = this.blocks[t.height] as Block;
            return {
              hash: t.hash,
              height: String(t.height),
              txIndex: t.txIndex,
              blockHash: block.hash,
              blockTime: block.time,
              protocolVersion: block.protocolVersion,
              kind: "regular",
              size: 100,
              outcome: t.outcome,
              segments: t.segments,
              identifiers: null,
            };
          });
        return answer(200, { transactions: rows });
      }

      case "/contracts/state": {
        if (address === null) return refuse(400, "invalid-request", "input.address: required");
        const h = heightParam("height");
        if (h === "bad") return refuse(400, "invalid-request", "input.height: expected digits");
        const asked = h ?? head.height;
        if (asked > head.height) return refuse(400, "height-ahead", "the height is above the committed height");
        const row = [...(this.states.get(address) ?? [])].reverse().find((s) => s.height <= asked);
        if (row === undefined) return refuse(404, "contract-not-found", "no block at or below the height touched the contract");
        const refusal = this.stateRefusals.get(address);
        if (refusal !== undefined) {
          const [status, message] = STATE_REFUSALS[refusal];
          return refuse(status, refusal, message);
        }
        const block = this.blocks[asked] as Block;
        const recorded = this.blocks[row.height] as Block;
        if (this.stateForm === "bytes") {
          return new Response(Uint8Array.from(row.bytes.slice(2).match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)), {
            headers: {
              "content-type": "application/octet-stream",
              "x-umbra-block-height": String(asked),
              "x-umbra-block-hash": block.hash,
              "x-umbra-block-version": String(block.protocolVersion),
              "x-umbra-state-height": String(row.height),
              "x-umbra-state-hash": recorded.hash,
              "x-umbra-state-version": String(recorded.protocolVersion),
            },
          });
        }
        if (asked < this.parametersFrom) return refuse(404, "height-not-stored", "this database holds no ledger parameters at the height");
        return answer(200, {
          block: { height: String(asked), hash: block.hash, protocolVersion: block.protocolVersion },
          state: { height: String(row.height), hash: recorded.hash, protocolVersion: recorded.protocolVersion, bytes: row.bytes },
          parameters: this.parameters,
        });
      }

      case "/chain/parameters": {
        const h = heightParam("height");
        if (h === "bad") return refuse(400, "invalid-request", "input.height: expected digits");
        const asked = h ?? head.height;
        if (asked > head.height) return refuse(400, "height-ahead", "the height is above the committed height");
        if (asked < this.parametersFrom) return refuse(404, "height-not-stored", "this database holds no ledger parameters at the height");
        return answer(200, { height: String(asked), parameters: this.parameters });
      }

      case "/contracts/deploy": {
        if (address === null) return refuse(400, "invalid-request", "input.address: required");
        const d = this.deploys.get(address);
        if (d === undefined || d.height > head.height) return refuse(404, "contract-not-found", "no applied deploy created the contract");
        const block = this.blocks[d.height] as Block;
        return answer(200, {
          deploy: { height: String(d.height), blockHash: block.hash, blockTime: block.time, txIndex: d.txIndex, txHash: d.txHash, outcome: d.outcome, segment: 0 },
        });
      }

      case "/contracts/events": {
        if (address === null) return refuse(400, "invalid-request", "input.address: required");
        const limitParam = heightParam("limit");
        if (limitParam === "bad" || (limitParam !== undefined && (limitParam < 1 || limitParam > 1000))) return refuse(400, "invalid-request", "input.limit: 1 to 1000");
        const limit = limitParam ?? 100;
        let cursor: Cursor;
        const given = q.get("cursor");
        if (given !== null) {
          if (q.has("types") || q.has("fromHeight") || q.has("toHeight")) return refuse(400, "cursor-mismatch", "cursor: given beside a selection it carries");
          if (!/^[A-Za-z0-9_-]{1,2048}$/.test(given)) return refuse(400, "invalid-request", "input.cursor: expected a cursor this route gave");
          const decoded = decodeCursor(given);
          if (decoded === undefined) return refuse(400, "invalid-cursor", "cursor: not a cursor of this route");
          if (decoded.a !== address) return refuse(400, "cursor-mismatch", "cursor: not a cursor this route gave for this address");
          if (decoded.snap > head.height) return refuse(400, "height-ahead", "the cursor's pass is above the committed height");
          cursor = decoded;
        } else {
          const from = heightParam("fromHeight");
          const to = heightParam("toHeight");
          if (from === "bad" || to === "bad") return refuse(400, "invalid-request", "input: heights are digits");
          const types = q.get("types");
          const names = types === null ? null : types.split(",");
          if (names !== null && (names.some((n) => !EVENT_TYPE_NAMES.includes(n)) || new Set(names).size !== names.length)) {
            return refuse(400, "invalid-request", "input.types: event types separated by commas, each at most once");
          }
          if (from !== undefined && to !== undefined && from > to) return refuse(400, "empty-range", "fromHeight is above toHeight");
          // A toHeight above the committed height is read as it; a fromHeight above it matches nothing.
          cursor = { a: address, t: names, f: from ?? 0, to: Math.min(to ?? head.height, head.height), last: [-1, -1, -1], snap: head.height };
        }
        const after = (e: MockEvent): boolean => {
          const [h, t, l] = cursor.last;
          return e.height > h || (e.height === h && (e.txIndex > t || (e.txIndex === t && e.logIndex > l)));
        };
        const matching = (this.events.get(address) ?? []).filter(
          (e) => e.height >= cursor.f && e.height <= Math.min(cursor.to, cursor.snap) && after(e) && (cursor.t === null || cursor.t.includes(e.eventType)),
        );
        const page = matching.slice(0, limit);
        const last = page.at(-1);
        const nextCursor = matching.length > limit && last !== undefined ? encodeCursor({ ...cursor, last: [last.height, last.txIndex, last.logIndex] }) : null;
        // Unresolved sites in the positions the page covers: after the previous page's last event, through this page's
        // last event (through the range's end on the last page). Sites are counted by height here.
        const coveredTo = nextCursor === null ? Math.min(cursor.to, cursor.snap) : (last as MockEvent).height;
        const unresolvedSites = (this.unresolved.get(address) ?? []).filter((h) => h >= Math.max(cursor.f, cursor.last[0] + 1) && h <= coveredTo).length;
        const events = page.map((e) => {
          const block = this.blocks[e.height] as Block;
          return {
            height: String(e.height),
            txIndex: e.txIndex,
            logIndex: e.logIndex,
            txHash: e.txHash,
            blockHash: block.hash,
            protocolVersion: block.protocolVersion,
            entryPoint: { hex: utf8Hex(e.entryPoint ?? "mint"), utf8: e.entryPoint ?? "mint" },
            logicalSegment: 0,
            physicalSegment: e.physicalSegment ?? null,
            version: e.version ?? 1,
            eventType: e.eventType,
            fields: e.fields,
            ...(e.fieldsError === undefined ? {} : { fieldsError: e.fieldsError }),
            data: e.data,
          };
        });
        return answer(200, { ...read, events, nextCursor, unresolvedSites });
      }

      default:
        return refuse(404, "not-found");
    }
  }
}
