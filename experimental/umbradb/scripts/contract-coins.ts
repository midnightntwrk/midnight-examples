// Read-only: builds the spend of every coin a private-tip-jar holds on chain, first with the empty Zswap state
// UmbraDB's provider gives, then with the one read by contract-coins.ts. Submits nothing.
// Usage: npx vite-node experimental/umbradb/scripts/contract-coins.ts <tip jar address>

import * as ledger from '@midnightntwrk/ledger-v9';
import { ContractState } from '@midnightntwrk/midnight-js-protocol/v9/compact-runtime';

import { ledger as jarLedger } from '../../../examples/private-tip-jar/contract/managed/private-tip-jar/contract/index.js';
import { contractCoinStates } from '../contract-coins.js';
import { retryingFetch } from '../fetch.js';
import { umbradbPublicDataProvider } from '../provider/index.js';

const address = process.argv[2]!.replace(/^0x/, '');
const url = process.env['MIDNIGHT_UMBRADB_URL'] ?? 'https://preprod.umbradb.com';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const states = contractCoinStates({ url, fetch: retryingFetch, onRead: (cost) => console.log('read', JSON.stringify(cost)) });

for (const [name, zswapChainState] of [['empty state', undefined], ['contract-coins', states], ['contract-coins, again', states]] as const) {
  const provider = umbradbPublicDataProvider({ url, fetch: retryingFetch, ...(zswapChainState && { zswapChainState }) });
  const read = await provider.queryZSwapAndContractState(address as never);
  const state = read!.contractState.deserialize({ v9: ContractState } as never) as ContractState;
  const jar = jarLedger(state.data);
  const zswap = ledger.ZswapChainState.deserialize(read!.zswapChainState.serialize()).postBlockUpdate(new Date(), 3600n);
  for (const [, coin] of jar.pot) {
    const info = { nonce: hex(coin.nonce), type: hex(coin.color), value: coin.value, mt_index: coin.mt_index };
    try {
      const input = ledger.ZswapInput.newContractOwned(info, 0, address, zswap);
      console.log(`${name}: index ${coin.mt_index}, value ${coin.value}: spend built, nullifier ${input.nullifier.slice(0, 12)}…`);
    } catch (error) {
      console.log(`${name}: index ${coin.mt_index}, value ${coin.value}: ${String(error)}`);
    }
  }
}
process.exit(0);
