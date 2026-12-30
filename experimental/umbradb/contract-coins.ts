// The Zswap state Midnight.js needs to spend shielded coins a contract holds, read from UmbraDB.
//
// Midnight.js hands the ledger a `ZswapChainState`, from which the ledger takes one thing: the coin's Merkle path.
// UmbraDB's provider gives an empty state, so such a call fails with `invalid index into sparse merkle tree` (gap 1 of
// https://github.com/midnightntwrk/umbradb/issues/230). This file fills the state in:
//
// 1. Which coins: every call of a contract records its state, so `/contracts/states` names the blocks that can give it
//    a coin, and `/chain/blocks?include=zswap` gives those blocks' outputs with their owner and tree index.
// 2. Their paths: UmbraDB cuts the tree into groups of 256. The groups' roots are a public file; a group's commitments
//    come from the private-read table `paths`, read here with the wallet package's own client.
// 3. The state: written in the ledger's serialization, tag `zswap-ledger-state[v5]`, with the contract's coins as
//    leaves and the rest of the tree as hashes. The layout was learned from `page/src/zswap-state.ts` of
//    https://github.com/midnight-experiments/umbradb-evm-cft-passport (MIT OR Apache-2.0), which writes one coin.
//
// A wrong answer cannot redirect a spend: each path must lead to the tree's root, and the network checks that root.

import * as ledger from '@midnightntwrk/ledger-v9';

// The package exports only its wallet, so its private reads are taken from its files. package-lock.json pins them.
import { nodePlatform } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/platform/node.js';
import { masksAt } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/private/masks.js';
import { readRecords } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/private/private-call.js';
import { isHeightBusy, isHeightLost, PassReads, sideBySide } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/private/reads.js';
import type { PrivateClientContext } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/private/types.js';
import { createUmbraClient } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/umbradb/client.js';
import { createMeter } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/umbradb/meter.js';
import { defaultTiming } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/umbradb/timing.js';
import { ledgerTreeHash } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/vendor/umbradb/ledger/merkle-hash.js';
import { GROUP_SIZE, merklePath, NODE_BYTES } from '../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/vendor/umbradb/private-sync/merkle/index.js';

const TREE_DEPTH = 32;
/** The server publishes a block's tree some seconds after the block. */
const TIMEOUT_MS = 90_000;
/** Newer heights taken when the server lets go of one while it is read. */
const TRIES = 3;
/** Requests one private call holds. */
const CALL_REQUESTS = 32;

const fromHex = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.replace(/^0x/, ''), 'hex'));
const equal = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

export type ContractCoin = { readonly position: number; readonly commitment: Uint8Array };

/** The commitment tree at one height: its size, the roots of its groups and its own, and the groups that were read. */
export type Tree = {
  readonly size: number;
  readonly closedRoots: Uint8Array;
  readonly openRoot: Uint8Array;
  readonly root?: Uint8Array;
  readonly groups: ReadonlyMap<number, Uint8Array>;
};

const treeHash = ledgerTreeHash(ledger as never);

/** A SCALE compact integer from its little-endian bytes. */
const compact = (littleEndian: Uint8Array): number[] => {
  let length = littleEndian.length;
  while (length > 0 && littleEndian[length - 1] === 0) length -= 1;
  const value = littleEndian.subarray(0, Math.min(length, 4)).reduceRight((sum, byte) => sum * 256 + byte, 0);
  if (length > 4 || value >= 2 ** 30) return [((Math.max(length, 4) - 4) << 2) | 3, ...littleEndian.subarray(0, Math.max(length, 4))];
  const [bytes, mode] = value < 2 ** 6 ? [1, 0] : value < 2 ** 14 ? [2, 1] : [4, 2];
  return Array.from({ length: bytes }, (_, i) => Math.floor((value * 4 + mode) / 256 ** i) % 256);
};
const integer = (n: number): number[] => compact(Uint8Array.from({ length: 4 }, (_, i) => Math.floor(n / 256 ** i) % 256));

// The first data byte of each kind of tree node, and that of a present option.
const [LEAF, COLLAPSED, STUB, NODE] = [0, 1, 2, 3];
const SOME = 0;

/** The serialized Zswap state that holds `coins`, all owned by `contract`, and the rest of `tree` as hashes. */
export function zswapStateOf(contract: Uint8Array, coins: readonly ContractCoin[], tree: Tree): Uint8Array {
  if (coins.length === 0) return new ledger.ZswapChainState().serialize();
  const leaves = new Map<number, Uint8Array>();
  /** The hashes on and beside the coins' paths, by `level/index`. */
  const hashes = new Map<string, Uint8Array>();
  const onPath = new Set<string>();
  for (const { position, commitment } of coins) {
    const group = tree.groups.get(Math.floor(position / GROUP_SIZE));
    if (group === undefined) throw new Error(`the group of tree index ${position} was not read`);
    const slot = (position % GROUP_SIZE) * NODE_BYTES;
    if (!equal(group.subarray(slot, slot + NODE_BYTES), commitment)) throw new Error(`UmbraDB's tree holds another coin at index ${position}`);
    const path = merklePath(treeHash, tree, position, group, tree.root && { expectedRoot: tree.root });
    leaves.set(position, commitment);
    onPath.add(`0/${position}`);
    let at = path.leaf;
    path.siblings.forEach((sibling, level) => {
      const index = Math.floor(position / 2 ** level);
      hashes.set(`${level}/${index % 2 === 0 ? index + 1 : index - 1}`, sibling);
      at = path.goesLeft[level] ? treeHash.node(at, sibling) : treeHash.node(sibling, at);
      const parent = `${level + 1}/${Math.floor(index / 2)}`;
      hashes.set(parent, at);
      onPath.add(parent);
    });
  }

  // Nodes, children before parents, each a list of child indexes and its data. Equal nodes are written once.
  const out: number[][] = [];
  const written = new Map<string, number>();
  const node = (children: number[], data: number[]): number => {
    const bytes = [...integer(children.length), ...children.flatMap(integer), ...integer(data.length), ...data];
    const key = bytes.join();
    const known = written.get(key);
    if (known !== undefined) return known;
    written.set(key, out.push(bytes) - 1);
    return out.length - 1;
  };
  const branch = (level: number, index: number): number[] => [
    node([], compact(hashes.get(`${level}/${index}`)!)),
    subtree(level - 1, 2 * index),
    subtree(level - 1, 2 * index + 1),
  ];
  const subtree = (level: number, index: number): number => {
    if (!onPath.has(`${level}/${index}`)) {
      const isEmpty = index * 2 ** level >= tree.size;
      return node([], isEmpty ? [STUB, level] : [COLLAPSED, ...compact(hashes.get(`${level}/${index}`)!), level]);
    }
    if (level === 0) return node([node([], [...contract])], [LEAF, ...leaves.get(index)!, SOME]);
    return node(branch(level, index), [NODE, SOME, level]);
  };
  // The root also holds the state's other fields, all empty: commitments, first free index, nullifiers, past roots.
  const root = branch(TREE_DEPTH, 0);
  const empty = node([], [0]);
  node([...root, empty, empty, empty, empty], [NODE, SOME, TREE_DEPTH, 0]);

  const bytes = Uint8Array.from([...new TextEncoder().encode('midnight:zswap-ledger-state[v5]:'), ...integer(out.length), ...out.flat()]);
  // Bytes the ledger would not take are refused here, not in the middle of a call.
  ledger.ZswapChainState.deserialize(bytes);
  return bytes;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type StatesPage = { height: string; states: { height: string }[]; nextCursor: string | null };
type BlocksPage = { blocks: { zswap?: { outputs: { commitment: string; treeIndex: string; contract: string | null }[] } }[]; next: string | null };

type Get = <T>(path: string, query: Record<string, string>, signal: AbortSignal) => Promise<T>;
type Scan = { height: number; coins: Map<number, ContractCoin> };

const getFrom = (url: string, fetchImpl: Fetch): Get => async <T>(path: string, query: Record<string, string>, signal: AbortSignal) => {
  const response = await fetchImpl(`${url.replace(/\/+$/, '')}${path}?${new URLSearchParams(query)}`, { signal });
  if (!response.ok) throw new Error(`UmbraDB answered ${response.status} for ${path}: ${(await response.text()).slice(0, 200)}`);
  return (await response.json()) as T;
};

const contractHex = (address: string): string => `0x${address.replace(/^0x/, '').toLowerCase()}`;

/** `prior` with the contract's coins of every later block, spent ones too: a path to a spent coin does no harm. */
async function scanCoins(get: Get, contract: string, prior: Scan, signal: AbortSignal): Promise<Scan> {
  const heights = new Set<string>();
  let readTo: number | undefined;
  let cursor: string | null = null;
  do {
    const from: Record<string, string> = cursor === null ? { since: String(prior.height) } : { cursor };
    const page: StatesPage = await get<StatesPage>('/contracts/states', { address: contract, limit: '1000', ...from }, signal);
    readTo ??= Number(page.height);
    for (const state of page.states) heights.add(state.height);
    cursor = page.nextCursor;
  } while (cursor !== null);
  const coins = new Map(prior.coins);
  await sideBySide([...heights], async (at) => {
    let from: string | null = at;
    while (from !== null && Number(from) <= Number(at)) {
      const page: BlocksPage = await get<BlocksPage>('/chain/blocks', { from, to: at, include: 'zswap' }, signal);
      for (const output of page.blocks.flatMap((block) => block.zswap?.outputs ?? [])) {
        if (output.contract !== contract) continue;
        const position = Number(output.treeIndex);
        coins.set(position, { position, commitment: fromHex(output.commitment) });
      }
      from = page.next;
    }
  });
  return { height: readTo, coins };
}

/** The tree index (`mt_index`) of a coin a contract received, by its commitment, once UmbraDB has its block. */
export async function contractCoinIndex(options: { url: string; fetch?: Fetch }, address: string, commitment: string): Promise<bigint> {
  const get = getFrom(options.url, options.fetch ?? ((input, init) => fetch(input, init)));
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const wanted = fromHex(commitment);
  let scan: Scan = { height: 0, coins: new Map() };
  for (;;) {
    scan = await scanCoins(get, contractHex(address), scan, signal);
    for (const coin of scan.coins.values()) if (equal(coin.commitment, wanted)) return BigInt(coin.position);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    signal.throwIfAborted();
  }
}

/** What the last read cost, for a script or a log. */
export type ReadCost = { coins: number; groups: number; treeHeight: number; ms: number; bytesUp: number; bytesDown: number };

/**
 * For the provider's `zswapChainState`: the state that spends any shielded coin a contract holds, or undefined for a
 * contract that never received one. Coins and full groups are kept, so a later call reads only what is new.
 */
export function contractCoinStates(options: { url: string; fetch?: Fetch; onRead?: (cost: ReadCost) => void }) {
  const baseUrl = options.url.replace(/\/+$/, '');
  const fetchImpl: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const scans = new Map<string, Scan>();
  const get = getFrom(baseUrl, fetchImpl);
  const fullGroups = new Map<number, Uint8Array>();

  /** The contract's coins up to `height` at least, by tree index. */
  const coinsOf = async (contract: string, height: number, signal: AbortSignal): Promise<ContractCoin[]> => {
    const scan = await scanCoins(get, contract, scans.get(contract) ?? { height: 0, coins: new Map() }, signal);
    if (scan.height < height) throw new Error(`UmbraDB listed the contract's blocks up to ${scan.height}, before block ${height}`);
    scans.set(contract, scan);
    return [...scan.coins.values()].sort((a, b) => a.position - b.position);
  };

  const treeFor = async (coins: readonly ContractCoin[], signal: AbortSignal) => {
    const wanted = [...new Set(coins.map(({ position }) => Math.floor(position / GROUP_SIZE)))];
    const last = Math.max(...coins.map(({ position }) => position));
    const meter = createMeter();
    const { monotonic } = nodePlatform;
    const client = createUmbraClient({ baseUrl, fetch: fetchImpl as typeof fetch, timing: defaultTiming, monotonic, meter, closed: signal });
    const { hash } = await client.block(0, 'nothing', { signal });
    // The reads use only these fields of the wallet's context. Which contract holds a coin is public, and this caller
    // has just asked for its state, so the call is not padded.
    const requestsPerTable = Math.min(wanted.length, CALL_REQUESTS);
    const context = { platform: nodePlatform, timing: defaultTiming, genesis: hash, requestsPerTable } as unknown as PrivateClientContext;
    const reads = new PassReads(context, client.area('shielded'), signal);
    const ipir = await nodePlatform.privateReads();
    const manifest = await reads.manifestAbove(-1, undefined, (m) => (m.names['commitments']?.entries ?? 0) > last);
    const size = manifest.names['commitments']!.entries!;
    const { root, openRoot } = manifest.names['paths'] as { root: string; openRoot: string };
    const groups = new Map(wanted.flatMap((group) => (fullGroups.has(group) ? [[group, fullGroups.get(group)!] as const] : [])));
    const closedRoots = await reads.file(manifest, 'paths', new Uint8Array());
    let missing = wanted.filter((group) => !groups.has(group));
    const masks = missing.length > 0 ? await masksAt(reads, undefined, manifest, ['paths']) : undefined;
    while (masks !== undefined && missing.length > 0) {
      for (const [group, record] of await readRecords(reads, ipir, manifest, masks, 'paths', missing)) {
        groups.set(group, record.slice(0, GROUP_SIZE * NODE_BYTES));
      }
      missing = missing.filter((group) => !groups.has(group));
    }
    const tree: Tree = { size, closedRoots, openRoot: fromHex(openRoot), root: fromHex(root), groups };
    return { tree, treeHeight: manifest.height, bytes: meter.totals() };
  };

  return async (address: string, height: number): Promise<Uint8Array | undefined> => {
    const started = performance.now();
    const contract = contractHex(address);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const coins = await coinsOf(contract, height, signal);
    if (coins.length === 0) return undefined;
    for (let tries = 1; ; tries += 1) {
      try {
        const { tree, treeHeight, bytes } = await treeFor(coins, signal);
        const state = zswapStateOf(fromHex(contract), coins, tree);
        // Every path led to the root, so the groups are right; a full one never changes.
        for (const [group, record] of tree.groups) if ((group + 1) * GROUP_SIZE <= tree.size) fullGroups.set(group, record);
        const { bytesUp, bytesDown } = bytes;
        options.onRead?.({ coins: coins.length, groups: tree.groups.size, treeHeight, ms: Math.round(performance.now() - started), bytesUp, bytesDown });
        return state;
      } catch (error) {
        if (tries === TRIES || !(isHeightLost(error) || isHeightBusy(error))) throw error;
      }
    }
  };
}
