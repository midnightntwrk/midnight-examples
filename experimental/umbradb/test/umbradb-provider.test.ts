import {
  ContractDeploy,
  ContractState,
  Intent,
  LedgerParameters,
  Transaction,
  UnshieldedOffer,
  ZswapChainState,
} from "@midnightntwrk/midnight-js-protocol/v9";
import { LEDGER_TRANSACTION_TAGS } from "@midnightntwrk/midnight-js-protocol/version";
import {
  type ContractEvent,
  FailEntirely,
  FailFallible,
  LedgerTransaction,
  type MidnightProvider,
  SegmentFail,
  SegmentSuccess,
  SucceedEntirely,
  WatchTimeoutError,
} from "@midnightntwrk/midnight-js-types";
import type { Observable } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getAllContractEvents,
  INDEX_LIMIT,
  MESSAGE_PREFIX,
  maxIdAt,
  packPosition,
  umbradbPublicDataProvider,
  unpackPosition,
} from "../provider/index.js";
import { blockHash, type MockEvent, MockUmbraDB, V9 } from "./mock-umbradb.js";

const ADDRESS = "5c1f".repeat(16);
const WIRE_ADDRESS = `0x${ADDRESS}`;
const TOKEN = "2b".repeat(32);
const POLL = 1000;

const stateWith = (balance: bigint): ContractState => {
  const state = new ContractState();
  state.balance = new Map([
    [{ tag: "unshielded", raw: TOKEN }, balance],
    [{ tag: "shielded", raw: "cd".repeat(32) }, 99n],
  ]);
  return state;
};
const stateBytes = (balance: bigint): Uint8Array => stateWith(balance).serialize();
const balanceOf = (bytes: Uint8Array): bigint | undefined =>
  [...ContractState.deserialize(bytes).balance].find(([t]) => t.tag === "unshielded")?.[1];

/** A real ledger 9 deploy, proved with the ledger's mock prover, with a guaranteed and a fallible unshielded output. */
const deployTransaction = () => {
  const deploy = new ContractDeploy(stateWith(1n));
  const intent = Intent.new(new Date(Date.now() + 3_600_000)).addDeploy(deploy);
  intent.guaranteedUnshieldedOffer = UnshieldedOffer.new([], [{ value: 10n, owner: "11".repeat(32), type: TOKEN }], []);
  intent.fallibleUnshieldedOffer = UnshieldedOffer.new([], [{ value: 3n, owner: "33".repeat(32), type: TOKEN }], []);
  const tx = Transaction.fromParts("undeployed", undefined, undefined, intent).mockProve();
  return {
    handle: LedgerTransaction.fromBytes("v9", "Finalized", tx.serialize()),
    hash: tx.transactionHash(),
    identifiers: tx.identifiers(),
    address: deploy.address,
  };
};

const innerProvider = (): MidnightProvider & { submitTx: ReturnType<typeof vi.fn> } => ({
  supportedEras: ["v9"],
  submitTx: vi.fn(async (tx: LedgerTransaction<"Finalized">) => tx.deserialize({ v9: Transaction }).identifiers()[0] as string),
});

const expectRefusal = (error: unknown, names: RegExp): void => {
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message.startsWith(MESSAGE_PREFIX)).toBe(true);
  expect((error as Error).message).toMatch(names);
};

const caught = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
};

let mock: MockUmbraDB;
const provider = (options: { pageSize?: number } = {}) =>
  umbradbPublicDataProvider({ url: "http://umbradb.test/", fetch: mock.fetch, pollIntervalMs: POLL, ...options });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: new Date("2026-12-14T00:00:00Z") });
  mock = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 11);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Advances the fake clock one poll at a time until `done` holds, at most `polls` times. */
const pollUntil = async (done: () => boolean, polls = 20): Promise<void> => {
  for (let i = 0; i < polls && !done(); i += 1) await vi.advanceTimersByTimeAsync(POLL);
  await vi.advanceTimersByTimeAsync(0);
};

const collect = <T>(observable: Observable<T>) => {
  const state = { values: [] as T[], error: undefined as unknown, complete: false };
  const subscription = observable.subscribe({
    next: (v) => state.values.push(v),
    error: (e: unknown) => {
      state.error = e;
    },
    complete: () => {
      state.complete = true;
    },
  });
  return { state, subscription };
};

describe("blocks and the protocol version", () => {
  it("serves the head, reusing a head read at most 1,000 ms old for the version and the latest block", async () => {
    const p = provider();
    expect(await p.queryLatestProtocolVersion()).toBe(V9);
    expect(await p.queryBlock()).toEqual({ hash: blockHash(10).slice(2), height: 10, protocolVersion: V9 });
    expect(mock.requestsTo("/chain/head")).toHaveLength(1);
    mock.mine();
    vi.advanceTimersByTime(1001);
    expect((await p.queryBlock())?.height).toBe(11);
    expect(mock.requestsTo("/chain/head")).toHaveLength(2);
  });

  it("reads a block by height and by hash, and gives null for one the server does not have", async () => {
    const p = provider();
    expect(await p.queryBlock({ type: "blockHeight", blockHeight: 4 })).toEqual({ hash: blockHash(4).slice(2), height: 4, protocolVersion: V9 });
    expect(await p.queryBlock({ type: "blockHash", blockHash: blockHash(7).slice(2) })).toMatchObject({ height: 7 });
    expect(await p.queryBlock({ type: "blockHeight", blockHeight: 500 })).toBeNull();
    expect(await p.queryBlock({ type: "blockHash", blockHash: "ee".repeat(32) })).toBeNull();
    expect(mock.requestsTo("/chain/block")).toEqual([
      "/chain/block?height=4",
      `/chain/block?hash=${blockHash(7)}`,
      "/chain/block?height=500",
      `/chain/block?hash=0x${"ee".repeat(32)}`,
    ]);
  });
});

describe("contract states", () => {
  beforeEach(() => {
    mock.setState(WIRE_ADDRESS, 3, stateBytes(30n));
    mock.setState(WIRE_ADDRESS, 8, stateBytes(80n));
  });

  it("reads the latest state with the parameters, and a state at a height", async () => {
    const p = provider();
    const latest = await p.queryContractState(ADDRESS);
    expect(latest?.protocolVersion).toBe(V9);
    expect(latest?.contractState.era).toBe("v9");
    expect(balanceOf(latest!.contractState.serialize())).toBe(80n);
    expect(latest?.ledgerParameters.era).toBe("v9");
    const past = await p.queryContractState(ADDRESS, { type: "blockHeight", blockHeight: 5 });
    expect(balanceOf(past!.contractState.serialize())).toBe(30n);
    expect(await p.queryContractState(ADDRESS, { type: "blockHeight", blockHeight: 2 })).toBeNull();
    expect(mock.requestsTo("/contracts/state")).toEqual([
      `/contracts/state?address=${WIRE_ADDRESS}`,
      `/contracts/state?address=${WIRE_ADDRESS}&height=5`,
      `/contracts/state?address=${WIRE_ADDRESS}&height=2`,
    ]);
  });

  it("pins a call the way midnight-js does: the head once, then the states at its hash in one request", async () => {
    const p = provider();
    await p.queryLatestProtocolVersion();
    const block = await p.queryBlock();
    const read = await p.queryZSwapAndContractState(ADDRESS, { type: "blockHash", blockHash: block!.hash });
    expect(balanceOf(read!.contractState.serialize())).toBe(80n);
    expect(read!.zswapChainState.era).toBe("v9");
    expect(read!.zswapChainState.serialize()).toEqual(new ZswapChainState().serialize());
    expect(mock.requests).toEqual(["/chain/head", `/contracts/state?address=${WIRE_ADDRESS}&height=10`]);
    expect(await p.queryZSwapAndContractState("77".repeat(32))).toBeNull();
  });

  it("turns an unknown block hash into a height with the block route", async () => {
    const p = provider();
    const read = await p.queryContractState(ADDRESS, { type: "blockHash", blockHash: blockHash(4).slice(2) });
    expect(balanceOf(read!.contractState.serialize())).toBe(30n);
    expect(mock.requests).toEqual([`/chain/block?hash=${blockHash(4)}`, `/contracts/state?address=${WIRE_ADDRESS}&height=4`]);
  });

  it("refuses a state whose block hash differs from the hash asked for", async () => {
    const p = provider();
    const block = await p.queryBlock({ type: "blockHeight", blockHeight: 9 });
    // The server now holds another block at that height.
    mock.blocks[9] = { ...mock.blocks[9]!, hash: blockHash(9, 1) };
    const error = await caught(() => p.queryContractState(ADDRESS, { type: "blockHash", blockHash: block!.hash }));
    expectRefusal(error, new RegExp(`asked at block ${block!.hash}.*answered for block ${blockHash(9, 1).slice(2)}`));
  });

  it("gives the state at the deploy's height for the deploy state", async () => {
    mock.addDeploy(WIRE_ADDRESS, { height: 3, txIndex: 0, txHash: `0x${"7d".repeat(32)}`, outcome: "success" });
    const read = await provider().queryDeployContractState(ADDRESS);
    expect(balanceOf(read!.contractState.serialize())).toBe(30n);
    expect(mock.requests).toEqual([`/contracts/deploy?address=${WIRE_ADDRESS}`, `/contracts/state?address=${WIRE_ADDRESS}&height=3`]);
    expect(await provider().queryDeployContractState("78".repeat(32))).toBeNull();
  });

  it("gives the state's unshielded balances", async () => {
    expect(await provider().queryUnshieldedBalances(ADDRESS)).toEqual([{ balance: 80n, tokenType: TOKEN }]);
    expect(await provider().queryUnshieldedBalances("79".repeat(32))).toBeNull();
  });

  it("waits for a contract state to appear, and stops at maxWaitMs", async () => {
    const other = "6a".repeat(32);
    const p = provider();
    const found = p.watchForContractState(other);
    const balances = p.watchForUnshieldedBalances(other);
    await vi.advanceTimersByTimeAsync(POLL * 2);
    mock.setState(`0x${other}`, 10, stateBytes(5n));
    await vi.advanceTimersByTimeAsync(POLL);
    expect(balanceOf((await found).contractState.serialize())).toBe(5n);
    expect(await balances).toEqual([{ balance: 5n, tokenType: TOKEN }]);

    const bounded = p.watchForContractState("6b".repeat(32), { maxWaitMs: 3500 });
    const outcome = bounded.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3500);
    expect(await outcome).toBeInstanceOf(WatchTimeoutError);
    expect(() => p.watchForContractState(other, { maxWaitMs: 0 })).toThrow(/maxWaitMs/);
  });

  it("refuses a state whose block has a protocol version midnight-js cannot place", async () => {
    mock.blocks[10] = { ...mock.blocks[10]!, protocolVersion: 9_000_000 };
    const error = await caught(() => provider().queryContractState(ADDRESS));
    expectRefusal(error, /protocol version 9000000/);
  });
});

describe("records of transactions", () => {
  it("keeps a submission and gives its record with the submitted handle as tx", async () => {
    const p = provider();
    const inner = innerProvider();
    const wrapped = p.keepSubmissions(inner);
    expect(wrapped.supportedEras).toEqual(["v9"]);
    const deploy = deployTransaction();
    const txId = await wrapped.submitTx(deploy.handle);
    expect(txId).toBe(deploy.identifiers[0]);

    // An older transaction with the same hash, at or below the head read before the submission, is not this one.
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 10, txIndex: 0, outcome: "failure", segments: [] });
    const watched = p.watchForTxData(txId);
    await vi.advanceTimersByTimeAsync(POLL);
    mock.mine();
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 11, txIndex: 2, outcome: "success", segments: [{ segment: 0, success: true }, { segment: 1, success: true }] });
    await vi.advanceTimersByTimeAsync(POLL);
    const record = await watched;
    expect(record).toMatchObject({
      era: "v9",
      status: SucceedEntirely,
      txId,
      txHash: deploy.hash,
      blockHeight: 11,
      blockHash: blockHash(11).slice(2),
      blockTimestamp: Date.parse(mock.blocks[11]!.time),
      blockAuthor: null,
      indexerId: 11 * INDEX_LIMIT + 2,
      protocolVersion: V9,
      fees: { paidFees: "0", estimatedFees: "0" },
      segmentStatusMap: undefined,
    });
    expect(record.tx).toBe(deploy.handle);
    expect(record.identifiers).toEqual(deploy.identifiers);
    expect(record.unshielded.created.map((u) => u.value)).toEqual([10n, 3n]);

    // The deploy is found by its address through the kept submission, without the deploy route.
    const byAddress = await p.watchForDeployTxData(deploy.address);
    expect(byAddress.tx).toBe(deploy.handle);
    expect(mock.requestsTo("/contracts/deploy")).toEqual([]);
  });

  it("follows a wallet-balanced transaction by any of its identifiers, the wallet's fee intent's included", async () => {
    const ttl = new Date(Date.now() + 3_600_000);
    /** A deploy's intent at `dappSegment` merged with an empty intent at `feeSegment`, as a wallet balances it. */
    const balanced = (dappSegment: number, feeSegment: number) => {
      const atSegment = (tx: ReturnType<typeof Transaction.fromParts>, segment: number) => {
        tx.intents = new Map([[segment, tx.intents!.get(1)!]]);
        return tx;
      };
      const dapp = atSegment(Transaction.fromParts("undeployed", undefined, undefined, Intent.new(ttl).addDeploy(new ContractDeploy(stateWith(1n)))), dappSegment);
      const fee = atSegment(Transaction.fromParts("undeployed", undefined, undefined, Intent.new(ttl)), feeSegment);
      return dapp.merge(fee).mockProve();
    };
    // A deploy (segment 1, the fee at 2) and a call's shape (segment 2 up, the fee at 1).
    for (const [dappSegment, feeSegment] of [[1, 2], [7, 1]] as const) {
      const tx = balanced(dappSegment, feeSegment);
      expect([...tx.intents!.keys()].sort((x, y) => x - y)).toEqual([...new Set([1, dappSegment, feeSegment])].sort((x, y) => x - y));
      const ids = tx.identifiers();
      expect(ids).toHaveLength(2);
      for (const id of ids) {
        const p = provider();
        const inner = { supportedEras: ["v9"] as const, submitTx: vi.fn(async () => id) };
        const handle = LedgerTransaction.fromBytes("v9", "Finalized", tx.serialize());
        expect(await p.keepSubmissions(inner as unknown as MidnightProvider).submitTx(handle)).toBe(id);
        const height = mock.mine();
        mock.addTransaction({ hash: `0x${tx.transactionHash()}`, height, txIndex: 0, outcome: "success", segments: null });
        const record = await p.watchForTxData(id);
        expect([record.txId, record.txHash, record.blockHeight, record.tx]).toEqual([id, tx.transactionHash(), height, handle]);
        expect(record.identifiers).toEqual(ids);
      }
    }
  });

  it("reads the head again after a record shows a higher block, even within 1,000 ms of the last head read", async () => {
    const p = provider();
    const deploy = deployTransaction();
    const txId = await p.keepSubmissions(innerProvider()).submitTx(deploy.handle);
    mock.mine();
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 11, txIndex: 0, outcome: "success", segments: null });
    expect((await p.watchForTxData(txId)).blockHeight).toBe(11);
    // A call built right after the record pins the block it reads: it must not be the head read before the submission.
    expect((await p.queryBlock())?.height).toBe(11);
    expect(mock.requestsTo("/chain/head")).toHaveLength(2);
  });

  it("gives a record without tx after a reload, from the deploy and transaction routes", async () => {
    const deploy = deployTransaction();
    const wire = `0x${deploy.address}`;
    mock.addDeploy(wire, { height: 6, txIndex: 1, txHash: `0x${deploy.hash}`, outcome: "success" });
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 6, txIndex: 1, outcome: "success", segments: null });
    const fresh = provider();
    const record = await fresh.watchForDeployTxData(deploy.address);
    expect(record.tx).toBeUndefined();
    expect(record).toMatchObject({ txId: "", identifiers: [], txHash: deploy.hash, blockHeight: 6, status: SucceedEntirely, unshielded: { created: [], spent: [] } });
    expect(mock.requests).toEqual([`/contracts/deploy?address=${wire}`, `/chain/transaction?hash=0x${deploy.hash}`]);
  });

  it("gives FailFallible with the segment results of a partial success, and drops the failed segment's outputs", async () => {
    const p = provider();
    const wrapped = p.keepSubmissions(innerProvider());
    const deploy = deployTransaction();
    const txId = await wrapped.submitTx(deploy.handle);
    mock.mine();
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 11, txIndex: 0, outcome: "partial", segments: [{ segment: 0, success: true }, { segment: 1, success: false }] });
    const record = await p.watchForTxData(txId);
    expect(record.status).toBe(FailFallible);
    expect(record.segmentStatusMap).toEqual(new Map([[0, SegmentSuccess], [1, SegmentFail]]));
    expect(record.unshielded.created.map((u) => u.value)).toEqual([10n]);
  });

  it("gives no unshielded effects for a transaction that failed entirely", async () => {
    const p = provider();
    const deploy = deployTransaction();
    const txId = await p.keepSubmissions(innerProvider()).submitTx(deploy.handle);
    mock.mine();
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 11, txIndex: 0, outcome: "failure", segments: null });
    const record = await p.watchForTxData(txId);
    expect(record.status).toBe(FailEntirely);
    expect(record.unshielded).toEqual({ created: [], spent: [] });
  });

  it("submits nothing when the handle does not decode as a ledger 9 transaction", async () => {
    const inner = innerProvider();
    const v8 = LedgerTransaction.fromBytes("v8", "Finalized", new TextEncoder().encode(`${LEDGER_TRANSACTION_TAGS.v8.Finalized}:\u0000`));
    await expect(provider().keepSubmissions(inner).submitTx(v8)).rejects.toThrow();
    expect(inner.submitTx).not.toHaveBeenCalled();
  });

  it("refuses a record whose block has a protocol version midnight-js cannot place", async () => {
    const p = provider();
    const deploy = deployTransaction();
    const txId = await p.keepSubmissions(innerProvider()).submitTx(deploy.handle);
    mock.protocolVersion = 9_000_000;
    mock.mine();
    mock.addTransaction({ hash: `0x${deploy.hash}`, height: 11, txIndex: 0, outcome: "success", segments: null });
    expectRefusal(await caught(() => p.watchForTxData(txId)), /protocol version 9000000/);
  });

  it("stops waiting for a transaction at maxWaitMs", async () => {
    const p = provider();
    const txId = await p.keepSubmissions(innerProvider()).submitTx(deployTransaction().handle);
    const outcome = p.watchForTxData(txId, { maxWaitMs: 2500 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await outcome).toBeInstanceOf(WatchTimeoutError);
  });
});

describe("positions in one number", () => {
  it("packs and unpacks heights and indexes, growing in chain order", () => {
    for (const [height, index] of [[0, 0], [3_705_915, 3], [2 ** 32 - 1, 2 ** 21 - 1]] as const) {
      expect(unpackPosition(packPosition(height, index, "logIndex"))).toEqual({ height, index });
    }
    expect(packPosition(10, 2 ** 21 - 1, "logIndex")).toBeLessThan(packPosition(11, 0, "logIndex"));
    expect(maxIdAt(10)).toBe(packPosition(11, 0, "logIndex") - 1);
    expect(Number.isSafeInteger(maxIdAt(2 ** 32 - 1))).toBe(true);
  });

  it("refuses a value out of range, naming the bound", () => {
    expect(() => packPosition(2 ** 32, 0, "logIndex")).toThrow(new RegExp(`^${MESSAGE_PREFIX}.*height 4294967296.*2\\^32`));
    expect(() => packPosition(1, 2 ** 21, "txIndex")).toThrow(new RegExp(`^${MESSAGE_PREFIX}.*txIndex 2097152.*2\\^21`));
    expect(() => packPosition(-1, 0, "logIndex")).toThrow(/2\^32/);
    expect(() => unpackPosition(2 ** 53)).toThrow(new RegExp(`^${MESSAGE_PREFIX}.*2\\^53`));
  });
});

/** A logged value's bytes as the events route gives them: the struct's bytes with the trailing zero bytes dropped. */
const atom = (structHex: string): string => `0x${structHex.replace(/(?:00)+$/, "")}`;

const miscEvent = (height: number, txIndex: number, logIndex: number, n: number): MockEvent => {
  const name = "6d".repeat(32);
  const payload = n.toString(16).padStart(2, "0").repeat(256);
  return {
    height,
    txIndex,
    logIndex,
    txHash: `0x${(height * 16 + txIndex).toString(16).padStart(64, "0")}`,
    eventType: "Misc",
    fields: { name: `0x${name}`, payload: `0x${payload}` },
    data: atom(name + payload),
  };
};

describe("contract events", () => {
  beforeEach(() => {
    let n = 0;
    for (let height = 1; height <= 10; height += 1) {
      for (let i = 0; i < 3; i += 1) mock.addEvent(WIRE_ADDRESS, miscEvent(height, i, i * 2, (n += 1)));
    }
    mock.addEvent(WIRE_ADDRESS, {
      height: 5,
      txIndex: 1,
      logIndex: 3,
      txHash: miscEvent(5, 1, 0, 0).txHash,
      eventType: "UnshieldedReceive",
      fields: { recipient: { kind: "user", value: `0x${"1f".repeat(32)}` }, domainSep: `0x${"00".repeat(32)}`, tokenType: `0x${TOKEN}`, amount: "400000" },
      // The recipient (a user's key, the contract slot zero), domainSep, tokenType, and 400000 as a little-endian amount.
      data: atom(`01${"1f".repeat(32)}${"00".repeat(64)}${TOKEN}801a06${"00".repeat(13)}`),
    });
  });

  it("maps an event: packed ids, maxId of the read, fields as midnight-js names them, hex without 0x", async () => {
    const [event] = await provider().queryContractEvents({ contractAddress: ADDRESS, types: ["Misc"] }, { limit: 1 });
    expect(event).toEqual({
      eventType: "Misc",
      id: packPosition(1, 0, "logIndex"),
      transactionId: packPosition(1, 0, "txIndex"),
      maxId: maxIdAt(10),
      payloadVersion: 1,
      protocolVersion: V9,
      contractAddress: ADDRESS,
      raw: "6d".repeat(32) + "01".repeat(256),
      name: "6d".repeat(32),
      payload: "01".repeat(256),
    });
    expect(mock.requests).toEqual([`/contracts/events?address=${WIRE_ADDRESS}&types=Misc&limit=1`]);
    const [receive] = await provider().queryContractEvents({ contractAddress: ADDRESS, types: ["UnshieldedReceive"] });
    expect(receive).toMatchObject({ recipient: { kind: "user", value: "1f".repeat(32) }, tokenType: TOKEN, amount: "400000", id: packPosition(5, 3, "logIndex") });
  });

  it("walks every page by cursor, one request per page, on the snapshot of the first page", async () => {
    const p = provider({ pageSize: 7 });
    // midnight-js's own helper shape: offset paging through queryContractEvents.
    const offsetOnly = { queryContractEvents: p.queryContractEvents.bind(p) };
    const seen: ContractEvent[] = [];
    for await (const event of getAllContractEvents(offsetOnly, { contractAddress: ADDRESS, types: ["Misc"] })) {
      seen.push(event);
      // An event added during the walk is not part of it.
      if (seen.length === 1) {
        mock.mine();
        mock.addEvent(WIRE_ADDRESS, miscEvent(11, 0, 0, 200));
      }
    }
    expect(seen).toHaveLength(30);
    expect(seen.map((e) => e.id)).toEqual([...seen.map((e) => e.id)].sort((a, b) => a - b));
    expect(seen.map((e) => unpackPosition(e.id).height)).toEqual(Array.from({ length: 30 }, (_, i) => Math.floor(i / 3) + 1));
    const requests = mock.requestsTo("/contracts/events");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toBe(`/contracts/events?address=${WIRE_ADDRESS}&types=Misc&limit=100`);

    mock.requests.length = 0;
    const walked: ContractEvent[] = [];
    for await (const event of getAllContractEvents(p, { contractAddress: ADDRESS, types: ["Misc"] })) walked.push(event);
    expect(walked).toHaveLength(31);
    expect(mock.requests).toHaveLength(5);
    expect(mock.requests.slice(1).every((r) => r.includes("cursor=") && !r.includes("types="))).toBe(true);
  });

  it("serves a walk by growing offset with one request per page", async () => {
    const p = provider();
    const filter = { contractAddress: ADDRESS, types: ["Misc" as const] };
    const pages = [];
    for (let offset = 0; offset < 40; offset += 10) pages.push(await p.queryContractEvents(filter, { limit: 10, offset }));
    expect(pages.map((page) => page.length)).toEqual([10, 10, 10, 0]);
    expect(new Set(pages.flat().map((e) => e.id)).size).toBe(30);
    expect(mock.requests).toHaveLength(3);
    // An offset that no walk reached is served by walking from the start.
    mock.requests.length = 0;
    const late = await provider().queryContractEvents(filter, { limit: 5, offset: 12 });
    expect(late.map((e) => unpackPosition(e.id))).toEqual(pages.flat().slice(12, 17).map((e) => unpackPosition(e.id)));
  });

  it("keeps only the events of one transaction for transactionHash", async () => {
    const hash = miscEvent(5, 1, 0, 0).txHash;
    mock.addTransaction({ hash, height: 5, txIndex: 1, outcome: "success", segments: null });
    const events = await provider().queryContractEvents({ contractAddress: ADDRESS, transactionHash: hash.slice(2) });
    expect(events.map((e) => [e.eventType, unpackPosition(e.transactionId)])).toEqual([
      ["Misc", { height: 5, index: 1 }],
      ["UnshieldedReceive", { height: 5, index: 1 }],
    ]);
    expect(mock.requests).toEqual([`/chain/transaction?hash=${hash}`, `/contracts/events?address=${WIRE_ADDRESS}&fromHeight=5&toHeight=5&limit=1000`]);
    // A transaction outside the filter's heights, and a hash no stored transaction has: nothing, and no events request.
    for (const filter of [{ transactionHash: hash.slice(2), fromBlock: 6 }, { transactionHash: hash.slice(2), toBlock: 4 }, { transactionHash: "ab".repeat(32) }]) {
      mock.requests.length = 0;
      expect(await provider().queryContractEvents({ contractAddress: ADDRESS, ...filter })).toEqual([]);
      expect(mock.requests).toEqual([`/chain/transaction?hash=0x${filter.transactionHash}`]);
    }
  });

  it("gives every event of a transaction hash one bound, the height the first events request was read at", async () => {
    // One hash stored twice, at height 5 (index 1, two events) and at height 8 (index 0, one event).
    const hash = miscEvent(5, 1, 0, 0).txHash;
    mock.addTransaction({ hash, height: 5, txIndex: 1, outcome: "success", segments: null });
    mock.addTransaction({ hash, height: 8, txIndex: 0, outcome: "success", segments: null });
    for (const event of mock.events.get(WIRE_ADDRESS)!) if (event.height === 8 && event.txIndex === 0) event.txHash = hash;
    // The head moves after every answer: 10 at the transaction lookup, 11 at the first events request, 12 at the second.
    const heads: number[] = [];
    mock.afterAnswer = () => {
      heads.push(mock.head);
      mock.mine();
    };
    const events = await provider().queryContractEvents({ contractAddress: ADDRESS, transactionHash: hash.slice(2) });
    mock.afterAnswer = undefined;
    expect(mock.requests).toEqual([
      `/chain/transaction?hash=${hash}`,
      `/contracts/events?address=${WIRE_ADDRESS}&fromHeight=5&toHeight=5&limit=1000`,
      `/contracts/events?address=${WIRE_ADDRESS}&fromHeight=8&toHeight=8&limit=1000`,
    ]);
    expect(heads).toEqual([10, 11, 12]);
    expect(events.map((e) => unpackPosition(e.transactionId))).toEqual([
      { height: 5, index: 1 },
      { height: 5, index: 1 },
      { height: 8, index: 0 },
    ]);
    // Not the transactions' heights (5, 8), not the lookup's (10), not the second events request's (12).
    expect(events.map((e) => e.maxId)).toEqual([maxIdAt(11), maxIdAt(11), maxIdAt(11)]);
    for (const event of events) expect(event.id).toBeLessThanOrEqual(event.maxId);
  });

  it("reads no top-level height or hash of the block, transaction, state and deploy answers, and no response header but the state's Content-Type", async () => {
    const hash = miscEvent(5, 1, 0, 0).txHash;
    mock.addTransaction({ hash, height: 5, txIndex: 1, outcome: "success", segments: null });
    mock.setState(WIRE_ADDRESS, 3, stateBytes(30n));
    mock.addDeploy(WIRE_ADDRESS, { height: 5, txIndex: 1, txHash: hash, outcome: "success" });
    // The stand-in's answers, with a read of those four bodies' top-level height or hash, and of any answer's headers
    // but the state's Content-Type, which says its form, made to throw. As on the server, the four bodies hold neither
    // field.
    const guarded: string[] = [];
    const fetch = async (input: string): Promise<Response> => {
      const answer = await mock.fetch(input);
      const path = new URL(input).pathname;
      let body = (await answer.json()) as Record<string, unknown>;
      if (path !== "/chain/head" && path !== "/contracts/events") {
        guarded.push(path);
        expect([path, "height" in body, "hash" in body]).toEqual([path, false, false]);
        body = new Proxy(body, {
          get: (target, key) => {
            if (key === "height" || key === "hash") throw new Error(`read the top-level ${key} of ${path}`);
            return Reflect.get(target, key) as unknown;
          },
        });
      }
      const response = {
        ok: answer.ok,
        status: answer.status,
        statusText: answer.statusText,
        json: async () => body,
        headers: {
          get: (name: string): string | null => {
            if (path === "/contracts/state" && name.toLowerCase() === "content-type") return answer.headers.get(name);
            throw new Error(`read the header ${name} of ${path}`);
          },
        },
      };
      return response as unknown as Response;
    };
    const p = umbradbPublicDataProvider({ url: "http://umbradb.test/", fetch, pollIntervalMs: POLL });
    expect((await p.queryBlock({ type: "blockHeight", blockHeight: 4 }))?.height).toBe(4);
    expect(balanceOf((await p.queryContractState(ADDRESS))!.contractState.serialize())).toBe(30n);
    expect(await p.queryDeployContractState(ADDRESS)).not.toBeNull();
    expect((await p.watchForDeployTxData(ADDRESS)).blockHeight).toBe(5);
    expect(await p.queryContractEvents({ contractAddress: ADDRESS, transactionHash: hash.slice(2) })).toHaveLength(2);
    expect([...new Set(guarded)].sort()).toEqual(["/chain/block", "/chain/transaction", "/contracts/deploy", "/contracts/state"]);
  });

  it("refuses fieldPrefixes before any request", async () => {
    const error = await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS, types: ["UnshieldedReceive"], fieldPrefixes: [{ fieldName: "tokenType", prefix: "2b" }] }));
    expectRefusal(error, /fieldPrefixes is not implemented; filter the events in the dApp/);
    expect(mock.requests).toEqual([]);
  });

  it("fails a read whose event the server could not decode, naming the fieldsError", async () => {
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(10, 2, 9, 0), eventType: "UnshieldedSpend", fields: null, fieldsError: "too-short" });
    expectRefusal(await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS, types: ["UnshieldedSpend"] })), /fieldsError too-short/);
  });

  it("gives raw as the route's data, whatever the event's physicalSegment", async () => {
    const zeros = { name: `0x${"00".repeat(32)}`, payload: `0x${"00".repeat(256)}` };
    // Height 10 holds three events whose physicalSegment is null, as events stored before the server kept it.
    mock.mine();
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(11, 0, 0, 5), physicalSegment: 2 });
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(11, 0, 1, 6), physicalSegment: null });
    // An all-zero struct: every byte dropped.
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(11, 0, 2, 0), fields: zeros, data: "0x", physicalSegment: 1 });
    // Any hex is passed through as it is.
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(11, 0, 3, 7), data: "0x6d69646e696768743a07" });
    // A Paused event has no fields to decode, so the server gives `{}` beside a null data; raw is a string all the same.
    mock.addEvent(WIRE_ADDRESS, { ...miscEvent(11, 0, 4, 8), eventType: "Paused", fields: {}, data: null, physicalSegment: 1 });
    const events = await provider().queryContractEvents({ contractAddress: ADDRESS, types: ["Misc", "Paused"], fromBlock: 10 });
    expect(events.map((e) => e.raw)).toEqual([
      "6d".repeat(32) + "1c".repeat(256),
      "6d".repeat(32) + "1d".repeat(256),
      "6d".repeat(32) + "1e".repeat(256),
      "6d".repeat(32) + "05".repeat(256),
      "6d".repeat(32) + "06".repeat(256),
      "",
      "6d69646e696768743a07",
      "",
    ]);
    // The event is midnight-js's shape whatever the server sent: it has no segment.
    for (const event of events.slice(0, 7)) expect(Object.keys(event).sort()).toEqual(Object.keys(events[0]!).sort());
    for (const event of events) {
      expect(event).not.toHaveProperty("physicalSegment");
      expect(event).not.toHaveProperty("logicalSegment");
    }
    expect(events[7]).toMatchObject({ eventType: "Paused", raw: "", id: packPosition(11, 4, "logIndex") });
    expect(events[7]).not.toHaveProperty("name");
    expect(events[5]).toMatchObject({ name: "00".repeat(32), payload: "00".repeat(256), id: packPosition(11, 2, "logIndex") });
  });

  it("reads an event without data: the read fails on its fieldsError, not on the data", async () => {
    for (const [logIndex, fieldsError] of [[7, "not-a-cell"], [9, "unknown-serialization"]] as const) {
      mock.addEvent(WIRE_ADDRESS, { ...miscEvent(10, 2, logIndex, 0), eventType: "UnshieldedSpend", fields: null, fieldsError, data: null, physicalSegment: 1 });
      const error = await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS, types: ["UnshieldedSpend"] }));
      expectRefusal(error, new RegExp(`log index ${logIndex} could not be decoded by the server \\(fieldsError ${fieldsError}\\)`));
      mock.events.get(WIRE_ADDRESS)!.pop();
    }
  });

  it("refuses data that is neither hex nor null", async () => {
    for (const data of ["6d6d", "0xZZ", "0x6", 7, undefined]) {
      mock.addEvent(WIRE_ADDRESS, { ...miscEvent(10, 2, 9, 0), eventType: "Paused", fields: {}, data: data as string });
      const error = await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS, types: ["Paused"] }));
      expectRefusal(error, /GET \/contracts\/events answered events\[0\]\.data as /);
      mock.events.get(WIRE_ADDRESS)!.pop();
    }
  });

  it("streams events from an id, inclusive, then live, with no gap and no repeat", async () => {
    const p = provider();
    const start = packPosition(9, 2, "logIndex");
    const { state, subscription } = collect(p.contractEventsObservable({ contractAddress: ADDRESS, types: ["Misc"] }, { startAt: { fromId: start } }));
    await pollUntil(() => state.values.length >= 5);
    await pollUntil(() => false, 2);
    expect(state.values.map((e) => unpackPosition(e.id))).toEqual([
      { height: 9, index: 2 },
      { height: 9, index: 4 },
      { height: 10, index: 0 },
      { height: 10, index: 2 },
      { height: 10, index: 4 },
    ]);
    const before = state.values.length;
    mock.mine();
    mock.addEvent(WIRE_ADDRESS, miscEvent(11, 0, 0, 77));
    await pollUntil(() => state.values.length > before);
    await pollUntil(() => false, 3);
    expect(state.values.map((e) => e.id)).toEqual([
      packPosition(9, 2, "logIndex"),
      packPosition(9, 4, "logIndex"),
      packPosition(10, 0, "logIndex"),
      packPosition(10, 2, "logIndex"),
      packPosition(10, 4, "logIndex"),
      packPosition(11, 0, "logIndex"),
    ]);
    subscription.unsubscribe();
    const sent = mock.requests.length;
    await pollUntil(() => false, 3);
    expect(mock.requests.length).toBe(sent);
    expect(state.error).toBeUndefined();
  });

  it("completes the event stream when the head reaches toBlock", async () => {
    const { state } = collect(provider().contractEventsObservable({ contractAddress: ADDRESS, types: ["Misc"], toBlock: 12 }, { startAt: { fromBlock: 10 } }));
    await pollUntil(() => state.values.length === 3);
    expect(state.complete).toBe(false);
    mock.mine(2);
    await pollUntil(() => state.complete);
    expect(state.complete).toBe(true);
    expect(state.values).toHaveLength(3);
  });

  it("ends the event stream with fieldPrefixes refused, before any request", async () => {
    const { state } = collect(provider().contractEventsObservable({ contractAddress: ADDRESS, types: ["Misc"], fieldPrefixes: [{ fieldName: "name", prefix: "6d" }] }));
    await vi.advanceTimersByTimeAsync(0);
    expectRefusal(state.error, /fieldPrefixes is not implemented/);
    expect(mock.requests).toEqual([]);
  });
});

describe("a server that answers states as bytes", () => {
  beforeEach(() => {
    mock.stateForm = "bytes";
    mock.setState(WIRE_ADDRESS, 3, stateBytes(30n));
    mock.setState(WIRE_ADDRESS, 8, stateBytes(80n));
  });

  it("gives the same reads as from the JSON, with the parameters of the block the state was asked at", async () => {
    const reads = async () => {
      const p = provider();
      const latest = await p.queryContractState(ADDRESS);
      const past = await p.queryZSwapAndContractState(ADDRESS, { type: "blockHeight", blockHeight: 5 });
      return [latest, past].map((read) => ({
        protocolVersion: read!.protocolVersion,
        state: read!.contractState.serialize(),
        parameters: read!.ledgerParameters.serialize(),
      }));
    };
    const fromBytes = await reads();
    expect(fromBytes.map((read) => balanceOf(read.state))).toEqual([80n, 30n]);
    expect(mock.requests).toEqual([
      `/contracts/state?address=${WIRE_ADDRESS}`,
      "/chain/parameters?height=10",
      `/contracts/state?address=${WIRE_ADDRESS}&height=5`,
      "/chain/parameters?height=5",
    ]);
    mock.stateForm = "json";
    expect(await reads()).toEqual(fromBytes);
  });

  it("asks for no parameters where a read gives none: the balances, the deploy's state, a wait and a stream", async () => {
    mock.addDeploy(WIRE_ADDRESS, { height: 3, txIndex: 0, txHash: `0x${"7d".repeat(32)}`, outcome: "success" });
    const p = provider();
    expect(await p.queryUnshieldedBalances(ADDRESS)).toEqual([{ balance: 80n, tokenType: TOKEN }]);
    expect(balanceOf((await p.queryDeployContractState(ADDRESS))!.contractState.serialize())).toBe(30n);
    expect(balanceOf((await p.watchForContractState(ADDRESS)).contractState.serialize())).toBe(80n);
    const { state, subscription } = collect(p.contractStateObservable(ADDRESS, { type: "latest" }));
    await pollUntil(() => state.values.length === 1);
    mock.mine(3);
    mock.setState(WIRE_ADDRESS, 11, stateBytes(110n));
    mock.setState(WIRE_ADDRESS, 13, stateBytes(130n));
    await pollUntil(() => state.values.length === 3);
    subscription.unsubscribe();
    expect(state.values.map((v) => [v.blockHeight, v.blockHash, balanceOf(v.value.contractState.serialize())])).toEqual([
      [8, blockHash(8).slice(2), 80n],
      [11, blockHash(11).slice(2), 110n],
      [13, blockHash(13).slice(2), 130n],
    ]);
    expect(mock.requestsTo("/chain/parameters")).toEqual([]);
  });

  it("reads the refusals as before, and fails with the server's words where it has no parameters", async () => {
    expect(await provider().queryContractState("77".repeat(32))).toBeNull();
    mock.parametersFrom = 6;
    const error = await caught(() => provider().queryContractState(ADDRESS, { type: "blockHeight", blockHeight: 4 }));
    expectRefusal(error, /\/chain\/parameters for the ledger parameters at height 4 answered 404 height-not-stored: this database holds no ledger parameters/);
    mock.stateRefusals.set(WIRE_ADDRESS, "ledger-8-state");
    expectRefusal(await caught(() => provider().queryContractState(ADDRESS)), /answered 501 ledger-8-state: the contract's state at the height was recorded under ledger 8/);
  });

  it("refuses an answer without a header that names a block, as a page sees one the server does not expose", async () => {
    for (const name of ["X-Umbra-Block-Height", "X-Umbra-State-Hash", "X-Umbra-State-Version"]) {
      const without = async (input: string) => {
        const answer = await mock.fetch(input);
        answer.headers.delete(name);
        return answer;
      };
      const error = await caught(() => umbradbPublicDataProvider({ url: "http://umbradb.test", fetch: without }).queryUnshieldedBalances(ADDRESS));
      expectRefusal(error, new RegExp(`GET /contracts/state answered ${name} as null`));
    }
  });
});

describe("state streams", () => {
  it("emits the latest state, then every recorded change in height order, reading back the ones a poll skipped", async () => {
    mock.setState(WIRE_ADDRESS, 4, stateBytes(40n));
    const p = provider();
    const { state, subscription } = collect(p.contractStateObservable(ADDRESS, { type: "latest" }));
    await pollUntil(() => state.values.length === 1);
    expect(state.values.map((v) => [v.blockHeight, v.blockHash, balanceOf(v.value.contractState.serialize())])).toEqual([[4, blockHash(4).slice(2), 40n]]);

    // One block changes the contract between two polls.
    mock.mine();
    mock.setState(WIRE_ADDRESS, 11, stateBytes(110n));
    await pollUntil(() => state.values.length === 2);
    expect(state.values[1]).toMatchObject({ blockHeight: 11, blockHash: blockHash(11).slice(2) });

    // Two blocks change it between two polls: two values, in height order.
    mock.mine(3);
    mock.setState(WIRE_ADDRESS, 12, stateBytes(120n));
    mock.setState(WIRE_ADDRESS, 14, stateBytes(140n));
    await pollUntil(() => state.values.length === 4);
    expect(state.values.slice(2).map((v) => [v.blockHeight, balanceOf(v.value.contractState.serialize())])).toEqual([[12, 120n], [14, 140n]]);
    expect(state.values.slice(2).map((v) => v.blockHash)).toEqual([blockHash(12).slice(2), blockHash(14).slice(2)]);
    await pollUntil(() => false, 2);
    expect(state.values).toHaveLength(4);
    subscription.unsubscribe();
    expect(state.error).toBeUndefined();
  });

  it("streams unshielded balances by the same polls", async () => {
    mock.setState(WIRE_ADDRESS, 4, stateBytes(40n));
    const { state, subscription } = collect(provider().unshieldedBalancesObservable(ADDRESS, { type: "latest" }));
    await pollUntil(() => state.values.length === 1);
    mock.mine();
    mock.setState(WIRE_ADDRESS, 11, stateBytes(41n));
    await pollUntil(() => state.values.length === 2);
    expect(state.values.map((v) => v.value)).toEqual([[{ balance: 40n, tokenType: TOKEN }], [{ balance: 41n, tokenType: TOKEN }]]);
    subscription.unsubscribe();
  });

  it("ends a replay from the past with a plain refusal", async () => {
    for (const config of [{ type: "all" }, { type: "blockHeight", blockHeight: 3 }, { type: "txId", txId: "00" }] as const) {
      const { state } = collect(provider().contractStateObservable(ADDRESS, config));
      expectRefusal(state.error, new RegExp(`replay of past contract states \\(${config.type}\\) is not implemented: this provider polls the state route`));
    }
    expect(mock.requests).toEqual([]);
  });

  it("ends the stream on a state whose protocol version midnight-js cannot place", async () => {
    mock.protocolVersion = 9_000_000;
    mock.mine();
    mock.setState(WIRE_ADDRESS, 11, stateBytes(1n));
    const { state } = collect(provider().contractStateObservable(ADDRESS, { type: "latest" }));
    await pollUntil(() => state.error !== undefined);
    expectRefusal(state.error, /protocol version 9000000/);
  });
});

describe("plain refusals", () => {
  it("refuses watchForTxData for an id this provider did not submit, naming the hash-only lookup", async () => {
    const error = await caught(() => provider().watchForTxData("00ab"));
    expectRefusal(error, /transaction id 00ab was not submitted through this provider, which finds transactions by hash only.*keepSubmissions/);
    expect(mock.requests).toEqual([]);
  });

  it("passes the server's own text through, prefixed", async () => {
    const error = await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS, fromBlock: 9, toBlock: 8 }));
    expectRefusal(error, new RegExp(`GET /contracts/events for the events of contract ${WIRE_ADDRESS} answered 400 empty-range: fromHeight is above toHeight`));
  });

  it("checks an address before any request; the server refuses a malformed one invalid-request", async () => {
    const upper = `0x${"5C1F".repeat(16)}`;
    const answer = await mock.fetch(`http://umbradb.test/contracts/state?address=${upper}`);
    expect([answer.status, ((await answer.json()) as { error: { code: string } }).error.code]).toEqual([400, "invalid-request"]);
    mock.requests.length = 0;
    await expect(provider().queryContractState("5c1f")).rejects.toThrow();
    expect(mock.requests).toEqual([]);
  });
});

describe("refusals of the served routes", () => {
  beforeEach(() => {
    mock.setState(WIRE_ADDRESS, 3, stateBytes(30n));
  });

  it("reads no head before the server has committed a block, and fails on any other 503", async () => {
    const empty = new MockUmbraDB(LedgerParameters.initialParameters().serialize(), 0);
    expect(await umbradbPublicDataProvider({ url: "http://umbradb.test", fetch: empty.fetch }).queryBlock()).toBeNull();
    const proxy = async () => new Response("upstream down", { status: 503, statusText: "Service Unavailable" });
    expectRefusal(await caught(() => umbradbPublicDataProvider({ url: "http://umbradb.test", fetch: proxy }).queryBlock()), /\/chain\/head for the head answered 503: Service Unavailable/);
  });

  it("gives null for no-block and height-ahead only; a 404 without that code fails, naming the block", async () => {
    const noModule = async () => new Response(JSON.stringify({ error: { code: "not-found", message: "no route" } }), { status: 404 });
    const error = await caught(() => umbradbPublicDataProvider({ url: "http://umbradb.test", fetch: noModule }).queryBlock({ type: "blockHeight", blockHeight: 4 }));
    expectRefusal(error, /\/chain\/block for the block at height 4 answered 404 not-found: no route/);
  });

  it("fails a state read at a height without stored parameters, naming the height, and never reads it as a missing contract", async () => {
    mock.parametersFrom = 6;
    const error = await caught(() => provider().queryContractState(ADDRESS, { type: "blockHeight", blockHeight: 4 }));
    expectRefusal(error, new RegExp(`for contract ${WIRE_ADDRESS} at height 4 answered 404 height-not-stored: this database holds no ledger parameters at the height`));
    expect(await provider().queryContractState(ADDRESS, { type: "blockHeight", blockHeight: 6 })).not.toBeNull();
    // A call's pinned read and a wait fail the same way rather than reading "no contract".
    mock.parametersFrom = 100;
    expectRefusal(await caught(() => provider().queryZSwapAndContractState(ADDRESS)), /at the committed height answered 404 height-not-stored/);
    expectRefusal(await caught(() => provider().watchForContractState(ADDRESS)), /height-not-stored/);
  });

  it("fails a ledger 8 state and a state too large for the server with the server's words", async () => {
    mock.stateRefusals.set(WIRE_ADDRESS, "ledger-8-state");
    expectRefusal(await caught(() => provider().queryContractState(ADDRESS)), /answered 501 ledger-8-state: the contract's state at the height was recorded under ledger 8/);
    mock.stateRefusals.set(WIRE_ADDRESS, "state-too-large");
    expectRefusal(await caught(() => provider().queryContractState(ADDRESS)), /answered 429 state-too-large: the contract's state is larger than this server's maxStateBytes/);
  });

  it("takes a recorded state's block hash from the state answer, with no block read", async () => {
    const { state, subscription } = collect(provider().contractStateObservable(ADDRESS, { type: "latest" }));
    await pollUntil(() => state.values.length === 1);
    expect(state.values[0]).toMatchObject({ blockHeight: 3, blockHash: blockHash(3).slice(2) });
    expect(mock.requestsTo("/chain/block")).toEqual([]);
    subscription.unsubscribe();
  });

  it("refuses a state answer without the recording block's hash", async () => {
    const withoutHash = async (input: string) => {
      const answer = (await (await mock.fetch(input)).json()) as { state: Record<string, unknown> };
      delete answer.state["hash"];
      return new Response(JSON.stringify(answer), { status: 200 });
    };
    const error = await caught(() => umbradbPublicDataProvider({ url: "http://umbradb.test", fetch: withoutHash }).queryContractState(ADDRESS));
    expectRefusal(error, /answered state.hash as undefined/);
  });

  it("reads a toBlock above the head as the head, and a stream from above the head as nothing yet", async () => {
    mock.addEvent(WIRE_ADDRESS, miscEvent(10, 0, 0, 1));
    expect(await provider().queryContractEvents({ contractAddress: ADDRESS, fromBlock: 9, toBlock: 50 })).toHaveLength(1);
    expect(mock.requests.at(-1)).toBe(`/contracts/events?address=${WIRE_ADDRESS}&fromHeight=9&toHeight=50&limit=100`);
    const { state, subscription } = collect(provider().contractEventsObservable({ contractAddress: ADDRESS }, { startAt: { fromBlock: 12 } }));
    await pollUntil(() => false, 2);
    expect(state.values).toEqual([]);
    expect(state.error).toBeUndefined();
    mock.mine(2);
    mock.addEvent(WIRE_ADDRESS, miscEvent(12, 0, 0, 2));
    await pollUntil(() => state.values.length === 1);
    expect(unpackPosition(state.values[0]!.id)).toEqual({ height: 12, index: 0 });
    subscription.unsubscribe();
  });

  it("fails an events read whose page covers log sites the server could not read", async () => {
    mock.addEvent(WIRE_ADDRESS, miscEvent(4, 0, 0, 1));
    mock.addEvent(WIRE_ADDRESS, miscEvent(8, 0, 0, 2));
    mock.unresolved.set(WIRE_ADDRESS, [6]);
    expect(await provider().queryContractEvents({ contractAddress: ADDRESS, toBlock: 5 })).toHaveLength(1);
    expectRefusal(await caught(() => provider().queryContractEvents({ contractAddress: ADDRESS })), /could not read 1 log site\(s\) of contract 5c1f.*events may be missing/);
  });

  it("passes the cursor refusals through", async () => {
    for (const [cursor, code] of [["bm90LWpzb24", "invalid-cursor"], ["a+b", "invalid-request"]] as const) {
      const answer = await mock.fetch(`http://umbradb.test/contracts/events?address=${WIRE_ADDRESS}&cursor=${encodeURIComponent(cursor)}`);
      expect([answer.status, ((await answer.json()) as { error: { code: string } }).error.code]).toEqual([400, code]);
    }
  });
});
