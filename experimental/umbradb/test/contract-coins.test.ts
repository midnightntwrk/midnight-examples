// The Zswap state written for a contract's coins, against the ledger's own.

import * as ledger from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { ledgerTreeHash } from '../../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/vendor/umbradb/ledger/merkle-hash.js';
import { groupRootOf } from '../../../node_modules/@midnightntwrk/wallet-sdk-umbradb-sync/dist/vendor/umbradb/private-sync/merkle/path.js';
import { type Tree, zswapStateOf } from '../contract-coins.js';

const OURS = '11'.repeat(32);
const OTHER = '22'.repeat(32);
const TOKEN = '00'.repeat(32);
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const hash = ledgerTreeHash(ledger as never);

/** A chain of `count` coins, those at `ours` held by OURS, with what UmbraDB publishes of its tree. */
function chain(count: number, ours: readonly number[]) {
  let state = new ledger.ZswapChainState();
  const infos = Array.from({ length: count }, (_, i) => ledger.createShieldedCoinInfo(TOKEN, BigInt(i + 1)));
  const commitments = infos.map((coin, i) => {
    const output = ledger.ZswapOutput.newContractOwned(coin, 0, ours.includes(i) ? OURS : OTHER);
    [state] = state.tryApply(ledger.ZswapOffer.fromOutput(output, TOKEN, coin.value));
    return bytes(output.commitment);
  });
  state = state.postBlockUpdate(new Date(1_700_000_000_000), 3600n);
  const groups = new Map<number, Uint8Array>();
  commitments.forEach((commitment, i) => {
    const group = Math.floor(i / 256);
    if (!groups.has(group)) groups.set(group, new Uint8Array(256 * 32));
    groups.get(group)!.set(commitment, (i % 256) * 32);
  });
  const full = Math.floor(count / 256);
  const roots = [...groups].map(([group, record]) => groupRootOf(hash, record, Math.min(256, count - group * 256)));
  const tree: Tree = { size: count, closedRoots: Uint8Array.from(Buffer.concat(roots.slice(0, full))), openRoot: roots[full] ?? new Uint8Array(32), groups };
  return { state, infos, tree, coins: ours.map((position) => ({ position, commitment: commitments[position]! })) };
}

const spend = (state: ledger.ZswapChainState, coin: ledger.ShieldedCoinInfo, position: number) =>
  ledger.ZswapInput.newContractOwned({ ...coin, mt_index: BigInt(position) }, 0, OURS, state);

describe('the Zswap state written for a contract', () => {
  it.each([[1, [0]], [2, [1]], [4, [1]], [16, [15]], [4, [0, 1]], [8, [1, 6]], [8, [0, 3, 4]], [32, [8, 9, 31]]])(
    "is byte for byte the ledger's own filtered state (%i coins, ours at %j)",
    (count, ours) => {
      const { state, coins, tree } = chain(count, ours);
      expect(Buffer.from(zswapStateOf(bytes(OURS), coins, tree)).toString('hex')).toBe(Buffer.from(state.filter(OURS).serialize()).toString('hex'));
    },
  );

  // 300 and 513 coins put ours in full groups, in the group still filling, and on both sides of a group's edge.
  it.each([[5, [2]], [37, [3, 20]], [300, [7, 255, 256, 299]], [513, [0, 300, 512]]])(
    'spends every coin, and the full chain state accepts it (%i coins, ours at %j)',
    (count, ours) => {
      const { state, infos, coins, tree } = chain(count, ours);
      const built = ledger.ZswapChainState.deserialize(zswapStateOf(bytes(OURS), coins, tree)).postBlockUpdate(new Date(), 3600n);
      for (const position of ours) {
        const input = spend(built, infos[position]!, position);
        const [after] = state.tryApply(ledger.ZswapOffer.fromInput(input, TOKEN, infos[position]!.value));
        expect(after.toString(true)).toContain(input.nullifier);
      }
    },
  );

  it('reproduces the reported failure when the state is empty', () => {
    const { infos } = chain(5, [2]);
    expect(() => spend(new ledger.ZswapChainState(), infos[2]!, 2)).toThrow(/invalid index into sparse merkle tree: 2/);
  });

  it('refuses a group that holds another coin, and a tree with another root', () => {
    const { coins, tree } = chain(5, [2]);
    expect(() => zswapStateOf(bytes(OURS), [{ ...coins[0]!, position: 3 }], tree)).toThrow(/another coin at index 3/);
    expect(() => zswapStateOf(bytes(OURS), coins, { ...tree, root: new Uint8Array(32).fill(1) })).toThrow();
  });
});
