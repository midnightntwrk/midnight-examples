// Every UmbraDB route the provider reads, and the shape of every answer it uses. Nothing else in the provider knows a
// path, a parameter name or a field of an answer: a change on the server side is a change to this file only.
//
// Conventions of the routes: byte values are lowercase `0x` hex; heights are decimal strings; indexes, sizes and
// protocol versions are JSON numbers; a refusal is `{ "error": { "code", "message" } }` with an HTTP status. The
// committed height an answer was read at is in its headers (`X-Umbra-Height`), which the provider does not read: the
// head and the events route also give it in the body (`height`), and that is the one the provider uses.
//
// The state route has two forms, told apart by the answer's `Content-Type`: a newer server answers the state's bytes
// (`application/octet-stream`), with the asked and the recording block in headers and no ledger parameters, which the
// parameters route gives; an older one answers JSON with all of it. The codes the provider acts on:
//
//   every route      503 no-committed-height (nothing committed yet); 400 invalid-request (a malformed parameter)
//   head             503 no-committed-height → null
//   block            400 height-ahead, 404 no-block → null
//   state            404 contract-not-found → not found; 400 height-ahead → ahead; 404 height-not-stored,
//                    501 ledger-8-state, 429 state-too-large → a failure with the server's words
//   parameters       any → a failure with the server's words
//   deploy           404 contract-not-found → null
//   events           400 empty-range, cursor-mismatch, invalid-cursor, height-ahead (a cursor's pass) → a failure; a
//                    toHeight above the committed height is read as it, a fromHeight above it gives an empty page

import type { ContractEventAddress, ContractEventType } from "@midnightntwrk/midnight-js-types";

import { UmbraDBProviderError, UmbraDBRouteError } from "./errors.js";
import { fromWireHex, hexToBytes, toWire32 } from "./hex.js";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Hashes in these types are hex without `0x`; bytes are decoded. */
export type Head = { readonly height: number; readonly hash: string; readonly protocolVersion: number };

export type Block = Head & { readonly blockTime: string };

export type Outcome = "success" | "partial" | "failure";

export type TransactionRow = {
  readonly height: number;
  readonly txIndex: number;
  readonly blockHash: string;
  readonly blockTime: string;
  readonly protocolVersion: number;
  readonly outcome: Outcome;
  /** Each segment's result, segment 0 first; null where the server does not record segment results. */
  readonly segments: readonly { readonly segment: number; readonly success: boolean }[] | null;
};

export type StateAnswer = {
  /** The block the state was asked at. */
  readonly block: Head;
  /** The state after the last block at or below the asked one that touched the contract. */
  readonly state: {
    readonly height: number;
    readonly protocolVersion: number;
    /** The hash of the block at `height`. */
    readonly hash: string;
    readonly bytes: Uint8Array;
  };
  /** The ledger parameters in force after `block`; undefined from a server that answers the state's bytes ({@link Routes.parameters}). */
  readonly parameters: Uint8Array | undefined;
};

export type Deploy = {
  readonly height: number;
  readonly blockHash: string;
  readonly txIndex: number;
  readonly txHash: string;
  readonly outcome: Outcome;
};

/** An event's fields, named and typed as midnight-js's `ContractEvent` names them; a null `Maybe` is absent. */
export type EventFields = Readonly<Record<string, string | ContractEventAddress | undefined>>;

export type EventRow = {
  readonly height: number;
  readonly txIndex: number;
  readonly logIndex: number;
  readonly txHash: string;
  readonly blockHash: string;
  readonly protocolVersion: number;
  readonly version: number;
  readonly eventType: ContractEventType;
  /** Null when the server could not decode the event's data; `fieldsError` then says why. */
  readonly fields: EventFields | null;
  readonly fieldsError: string | undefined;
  /**
   * The logged value's bytes, the struct as Compact lays it out with its trailing zero bytes dropped (empty for an
   * all-zero struct); null when the logged value is not one cell of one atom. `fields` is then null too, but for
   * `Paused` and `Unpaused`, which have no field to decode.
   */
  readonly data: string | null;
};

export type EventsAnswer = {
  readonly readHeight: number;
  readonly events: readonly EventRow[];
  readonly nextCursor: string | null;
  /**
   * Log sites of the contract the server could not read, in the positions this page covers: 0 but on a server that
   * runs the development-only fast log reader. Events may be missing where it is not 0.
   */
  readonly unresolvedSites: number;
};

export type EventsRequest =
  | {
      readonly address: string;
      readonly types: readonly ContractEventType[] | undefined;
      readonly fromHeight: number | undefined;
      readonly toHeight: number | undefined;
      readonly limit: number;
    }
  | { readonly address: string; readonly cursor: string; readonly limit: number };

/** The most events one request of the events route may ask for. */
export const EVENTS_ROUTE_LIMIT = 1000;

export const EVENT_TYPES: readonly ContractEventType[] = [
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

// Each event type's fields: the server's name, midnight-js's name, and the field's kind.
type FieldKind = "bytes" | "maybe-bytes" | "uint" | "maybe-uint" | "either";
const EVENT_FIELDS: Readonly<Record<ContractEventType, readonly (readonly [string, string, FieldKind])[]>> = {
  ShieldedSpend: [["nullifier", "nullifier", "bytes"]],
  ShieldedReceive: [
    ["commitment", "commitment", "bytes"],
    ["ciphertext", "ciphertext", "maybe-bytes"],
    ["contractAddress", "receivingContractAddress", "maybe-bytes"],
  ],
  ShieldedMint: [
    ["commitment", "commitment", "bytes"],
    ["domainSep", "domainSep", "bytes"],
    ["amount", "amount", "maybe-uint"],
  ],
  ShieldedBurn: [
    ["nullifier", "nullifier", "bytes"],
    ["amount", "amount", "maybe-uint"],
  ],
  UnshieldedSpend: [
    ["sender", "sender", "either"],
    ["domainSep", "domainSep", "bytes"],
    ["tokenType", "tokenType", "bytes"],
    ["amount", "amount", "uint"],
  ],
  UnshieldedReceive: [
    ["recipient", "recipient", "either"],
    ["domainSep", "domainSep", "bytes"],
    ["tokenType", "tokenType", "bytes"],
    ["amount", "amount", "uint"],
  ],
  UnshieldedMint: [
    ["domainSep", "domainSep", "bytes"],
    ["tokenType", "tokenType", "bytes"],
    ["amount", "amount", "uint"],
  ],
  UnshieldedBurn: [
    ["sender", "sender", "either"],
    ["tokenType", "tokenType", "bytes"],
    ["amount", "amount", "uint"],
  ],
  Paused: [],
  Unpaused: [],
  Misc: [
    ["name", "name", "bytes"],
    ["payload", "payload", "bytes"],
  ],
};

const STATE = "GET /contracts/state";
const PARAMETERS = "GET /chain/parameters";
const DEPLOY = "GET /contracts/deploy";
const EVENTS = "GET /contracts/events";
const HEAD = "GET /chain/head";
const BLOCK = "GET /chain/block";
const TRANSACTION = "GET /chain/transaction";

type Json = Record<string, unknown>;

const shapeError = (route: string, field: string, value: unknown): UmbraDBProviderError =>
  new UmbraDBProviderError(`${route} answered ${field} as ${JSON.stringify(value)}, which the provider cannot read`);

const obj = (route: string, field: string, value: unknown): Json => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw shapeError(route, field, value);
  return value as Json;
};

const height = (route: string, field: string, value: unknown): number => {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n)) throw shapeError(route, field, value);
  return n;
};

const int = (route: string, field: string, value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw shapeError(route, field, value);
  return value;
};

const str = (route: string, field: string, value: unknown): string => {
  if (typeof value !== "string") throw shapeError(route, field, value);
  return value;
};

const hex = (route: string, field: string, value: unknown): string => {
  try {
    return fromWireHex(value, `${route}'s ${field}`);
  } catch {
    throw shapeError(route, field, value);
  }
};

const hexOrNull = (route: string, field: string, value: unknown): string | null => (value === null ? null : hex(route, field, value));

const outcome = (route: string, field: string, value: unknown): Outcome => {
  if (value === "success" || value === "partial" || value === "failure") return value;
  throw shapeError(route, field, value);
};

const head = (route: string, field: string, value: unknown): Head => {
  const o = obj(route, field, value);
  return {
    height: height(route, `${field}.height`, o["height"]),
    hash: hex(route, `${field}.hash`, o["hash"]),
    protocolVersion: int(route, `${field}.protocolVersion`, o["protocolVersion"]),
  };
};

/** The block the state route's headers name with `prefix`: `X-Umbra-Block-…` the asked one, `X-Umbra-State-…` the recording one. */
const headOfHeaders = (headers: Headers, prefix: "X-Umbra-Block" | "X-Umbra-State"): Head => {
  const version = headers.get(`${prefix}-Version`);
  return {
    height: height(STATE, `${prefix}-Height`, headers.get(`${prefix}-Height`)),
    hash: hex(STATE, `${prefix}-Hash`, headers.get(`${prefix}-Hash`)),
    protocolVersion: int(STATE, `${prefix}-Version`, version !== null && /^\d+$/.test(version) ? Number(version) : version),
  };
};

const segments = (route: string, value: unknown): TransactionRow["segments"] => {
  if (value === null) return null;
  if (!Array.isArray(value)) throw shapeError(route, "segments", value);
  return value.map((s, i) => {
    const o = obj(route, `segments[${i}]`, s);
    const success = o["success"];
    if (typeof success !== "boolean") throw shapeError(route, `segments[${i}].success`, success);
    return { segment: int(route, `segments[${i}].segment`, o["segment"]), success };
  });
};

const eventField = (route: string, field: string, kind: FieldKind, value: unknown): string | ContractEventAddress | undefined => {
  switch (kind) {
    case "bytes":
      return hex(route, field, value);
    case "maybe-bytes":
      return value === null ? undefined : hex(route, field, value);
    case "uint":
      if (typeof value !== "string" || !/^\d+$/.test(value)) throw shapeError(route, field, value);
      return value;
    case "maybe-uint":
      if (value === null) return undefined;
      if (typeof value !== "string" || !/^\d+$/.test(value)) throw shapeError(route, field, value);
      return value;
    case "either": {
      const o = obj(route, field, value);
      const k = o["kind"];
      if (k !== "user" && k !== "contract") throw shapeError(route, `${field}.kind`, k);
      return { kind: k, value: hex(route, `${field}.value`, o["value"]) };
    }
  }
};

const eventRow = (route: string, value: unknown, i: number): EventRow => {
  const o = obj(route, `events[${i}]`, value);
  const eventType = o["eventType"];
  if (typeof eventType !== "string" || !EVENT_TYPES.includes(eventType as ContractEventType)) {
    throw shapeError(route, `events[${i}].eventType`, eventType);
  }
  const type = eventType as ContractEventType;
  let fields: EventFields | null = null;
  if (o["fields"] !== null) {
    const raw = obj(route, `events[${i}].fields`, o["fields"]);
    const mapped: Record<string, string | ContractEventAddress | undefined> = {};
    for (const [wire, name, kind] of EVENT_FIELDS[type]) {
      mapped[name] = eventField(route, `events[${i}].fields.${wire}`, kind, raw[wire]);
    }
    fields = mapped;
  }
  const fieldsError = o["fieldsError"];
  return {
    height: height(route, `events[${i}].height`, o["height"]),
    txIndex: int(route, `events[${i}].txIndex`, o["txIndex"]),
    logIndex: int(route, `events[${i}].logIndex`, o["logIndex"]),
    txHash: hex(route, `events[${i}].txHash`, o["txHash"]),
    blockHash: hex(route, `events[${i}].blockHash`, o["blockHash"]),
    protocolVersion: int(route, `events[${i}].protocolVersion`, o["protocolVersion"]),
    version: int(route, `events[${i}].version`, o["version"]),
    eventType: type,
    fields,
    fieldsError: typeof fieldsError === "string" ? fieldsError : undefined,
    data: hexOrNull(route, `events[${i}].data`, o["data"]),
  };
};

/** The refusal the server gave. */
type Refused = { readonly ok: false; readonly error: UmbraDBRouteError };
/** An answer that is not an error, or the refusal the server gave. */
type Answer = { readonly ok: true; readonly body: Json } | Refused;

const jsonOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
};

export class Routes {
  readonly #base: string;
  readonly #fetch: Fetch;

  constructor(url: string, fetchImpl: Fetch) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new UmbraDBProviderError(`url ${JSON.stringify(url)} is not a URL`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new UmbraDBProviderError(`url must be http or https, got ${parsed.protocol}`);
    }
    this.#base = parsed.href.replace(/\/+$/, "");
    this.#fetch = fetchImpl;
  }

  /** The response to a `GET`, its body unread, or the refusal the server gave. */
  async #send(
    route: string,
    path: string,
    query: Record<string, string | undefined>,
    subject: string,
    accept = "application/json",
  ): Promise<{ readonly ok: true; readonly response: Response } | Refused> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, v);
    const search = params.size === 0 ? "" : `?${params.toString()}`;
    const response = await this.#fetch(`${this.#base}${path}${search}`, { headers: { accept } });
    if (response.ok) return { ok: true, response };
    const body = await jsonOf(response);
    const error = typeof body === "object" && body !== null ? (body as Json)["error"] : undefined;
    const detail = typeof error === "object" && error !== null ? (error as Json) : {};
    const code = typeof detail["code"] === "string" ? detail["code"] : undefined;
    const message = typeof detail["message"] === "string" ? detail["message"] : response.statusText || "no message";
    return { ok: false, error: new UmbraDBRouteError(route, response.status, code, message, subject) };
  }

  async #get(route: string, path: string, query: Record<string, string | undefined>, subject: string): Promise<Answer> {
    const answer = await this.#send(route, path, query, subject);
    return answer.ok ? { ok: true, body: obj(route, "its body", await jsonOf(answer.response)) } : answer;
  }

  /** The latest stored block; null before the server has committed any. */
  async head(): Promise<Head | null> {
    const answer = await this.#get(HEAD, "/chain/head", {}, "the head");
    if (!answer.ok) {
      if (answer.error.code === "no-committed-height") return null;
      throw answer.error;
    }
    return head(HEAD, "the head", answer.body);
  }

  /** A block by height or by hash; null when the server has no such block (yet). */
  async block(by: { readonly height: number } | { readonly hash: string }): Promise<Block | null> {
    const query = "height" in by ? { height: String(by.height) } : { hash: toWire32(by.hash, "blockHash") };
    const subject = "height" in by ? `the block at height ${by.height}` : `block ${query.hash}`;
    const answer = await this.#get(BLOCK, "/chain/block", query, subject);
    if (!answer.ok) {
      if (answer.error.code === "no-block" || answer.error.code === "height-ahead") return null;
      throw answer.error;
    }
    const b = obj(BLOCK, "block", answer.body["block"]);
    return { ...head(BLOCK, "block", b), blockTime: str(BLOCK, "block.blockTime", b["blockTime"]) };
  }

  /** Every stored transaction with this hash, lowest height first; empty while none is stored. */
  async transaction(hash: string): Promise<readonly TransactionRow[]> {
    const wireHash = toWire32(hash, "transaction hash");
    const answer = await this.#get(TRANSACTION, "/chain/transaction", { hash: wireHash }, `transaction ${wireHash}`);
    if (!answer.ok) throw answer.error;
    const rows = answer.body["transactions"];
    if (!Array.isArray(rows)) throw shapeError(TRANSACTION, "transactions", rows);
    return rows.map((r, i) => {
      const o = obj(TRANSACTION, `transactions[${i}]`, r);
      return {
        height: height(TRANSACTION, `transactions[${i}].height`, o["height"]),
        txIndex: int(TRANSACTION, `transactions[${i}].txIndex`, o["txIndex"]),
        blockHash: hex(TRANSACTION, `transactions[${i}].blockHash`, o["blockHash"]),
        blockTime: str(TRANSACTION, `transactions[${i}].blockTime`, o["blockTime"]),
        protocolVersion: int(TRANSACTION, `transactions[${i}].protocolVersion`, o["protocolVersion"]),
        outcome: outcome(TRANSACTION, `transactions[${i}].outcome`, o["outcome"]),
        segments: segments(TRANSACTION, o["segments"]),
      };
    });
  }

  /**
   * A contract's state at a height (the latest committed one when omitted). `not-found` when no block at or below the
   * height touched the contract; `ahead` when the height is above the server's head. Any other refusal fails with the
   * server's words and the height: a height without a stored block or ledger parameters, a state recorded under
   * ledger 8, a state larger than the server reads. A server that answers the bytes gives no `parameters`.
   */
  async state(address: string, at?: number): Promise<StateAnswer | "not-found" | "ahead"> {
    const wireAddress = toWire32(address, "contractAddress");
    const answer = await this.#send(
      STATE,
      "/contracts/state",
      { address: wireAddress, height: at === undefined ? undefined : String(at) },
      `contract ${wireAddress} at ${at === undefined ? "the committed height" : `height ${at}`}`,
      "application/octet-stream, application/json",
    );
    if (!answer.ok) {
      if (answer.error.code === "contract-not-found") return "not-found";
      if (answer.error.code === "height-ahead") return "ahead";
      throw answer.error;
    }
    const { response } = answer;
    if (response.headers.get("Content-Type")?.startsWith("application/octet-stream")) {
      return {
        block: headOfHeaders(response.headers, "X-Umbra-Block"),
        state: { ...headOfHeaders(response.headers, "X-Umbra-State"), bytes: new Uint8Array(await response.arrayBuffer()) },
        parameters: undefined,
      };
    }
    const body = obj(STATE, "its body", await jsonOf(response));
    const s = obj(STATE, "state", body["state"]);
    return {
      block: head(STATE, "block", body["block"]),
      state: {
        height: height(STATE, "state.height", s["height"]),
        protocolVersion: int(STATE, "state.protocolVersion", s["protocolVersion"]),
        hash: hex(STATE, "state.hash", s["hash"]),
        bytes: hexToBytes(hex(STATE, "state.bytes", s["bytes"])),
      },
      parameters: hexToBytes(hex(STATE, "parameters", body["parameters"])),
    };
  }

  /** The ledger parameters in force after the block at a height. Any refusal fails with the server's words. */
  async parameters(at: number): Promise<Uint8Array> {
    const answer = await this.#get(PARAMETERS, "/chain/parameters", { height: String(at) }, `the ledger parameters at height ${at}`);
    if (!answer.ok) throw answer.error;
    return hexToBytes(hex(PARAMETERS, "parameters", answer.body["parameters"]));
  }

  /** Where the contract at this address was deployed; null when no applied deploy created it. */
  async deploy(address: string): Promise<Deploy | null> {
    const wireAddress = toWire32(address, "contractAddress");
    const answer = await this.#get(DEPLOY, "/contracts/deploy", { address: wireAddress }, `contract ${wireAddress}`);
    if (!answer.ok) {
      if (answer.error.code === "contract-not-found") return null;
      throw answer.error;
    }
    const d = obj(DEPLOY, "deploy", answer.body["deploy"]);
    return {
      height: height(DEPLOY, "deploy.height", d["height"]),
      blockHash: hex(DEPLOY, "deploy.blockHash", d["blockHash"]),
      txIndex: int(DEPLOY, "deploy.txIndex", d["txIndex"]),
      txHash: hex(DEPLOY, "deploy.txHash", d["txHash"]),
      outcome: outcome(DEPLOY, "deploy.outcome", d["outcome"]),
    };
  }

  /** One page of a contract's events, in (height, transaction index, log index) order. */
  async events(request: EventsRequest): Promise<EventsAnswer> {
    const wireAddress = toWire32(request.address, "contractAddress");
    const query =
      "cursor" in request
        ? { address: wireAddress, cursor: request.cursor, limit: String(request.limit) }
        : {
            address: wireAddress,
            types: request.types === undefined ? undefined : request.types.join(","),
            fromHeight: request.fromHeight === undefined ? undefined : String(request.fromHeight),
            toHeight: request.toHeight === undefined ? undefined : String(request.toHeight),
            limit: String(request.limit),
          };
    const answer = await this.#get(EVENTS, "/contracts/events", query, `the events of contract ${wireAddress}`);
    if (!answer.ok) throw answer.error;
    const events = answer.body["events"];
    if (!Array.isArray(events)) throw shapeError(EVENTS, "events", events);
    const next = answer.body["nextCursor"];
    if (next !== null && typeof next !== "string") throw shapeError(EVENTS, "nextCursor", next);
    return {
      readHeight: height(EVENTS, "height", answer.body["height"]),
      events: events.map((e, i) => eventRow(EVENTS, e, i)),
      nextCursor: next,
      unresolvedSites: int(EVENTS, "unresolvedSites", answer.body["unresolvedSites"]),
    };
  }
}
