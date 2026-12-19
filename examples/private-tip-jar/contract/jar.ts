// SPIKE: typed facade over the MoonBit off-chain flow (contract/mbt/jar),
// built with `npm run build:mbt`. MoonBit's generated .d.ts types its opaque
// values and Promises as `any`, so the real types are pinned here.
import { type ContractStateRead } from '@midnightntwrk/midnight-js-types';
import * as mbt from './mbt/_build/js/release/build/jar/jar.js';
import { CompiledPrivateTipJarContract, ledger, type Ledger } from './index.js';
import { ledgerState, type PrivateTipJarProviders } from '../src/providers.js';

export type Coin = { nonce: Uint8Array; color: Uint8Array; value: bigint };

/** What MoonBit can't build itself: the compiled contract and a ledger decoder. */
export const jar = {
  compiledContract: CompiledPrivateTipJarContract,
  decode: (read: ContractStateRead): Ledger => ledger(ledgerState(read)),
};

type P = PrivateTipJarProviders;

export const deployJar = (p: P, privateStateId: string, ownerSk: Uint8Array, tipColor: Uint8Array): Promise<string> =>
  mbt.deployJar(p, jar, privateStateId, ownerSk, tipColor);

export const tip = (p: P, address: string, privateStateId: string, coin: Coin): Promise<void> =>
  mbt.tip(p, jar, address, privateStateId, coin);

export const withdraw = (p: P, address: string, privateStateId: string, key: Uint8Array): Promise<void> =>
  mbt.withdraw(p, jar, address, privateStateId, key);

export const potKeys = (p: P, address: string): Promise<Uint8Array[]> => mbt.potKeys(p, jar, address);

export const withdrawAll = (p: P, address: string, privateStateId: string): Promise<Uint8Array[]> =>
  mbt.withdrawAll(p, jar, address, privateStateId);
