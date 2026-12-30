Copied from https://github.com/midnight-experiments/umbra-midnight-js-dapp
(`src/umbradb-provider/`, commit 550dbe7f728c5e432a6fdffbaf4dbc649e677b9c, Apache-2.0, see LICENSE).

Changes made here:
- imports renamed from `@midnight-ntwrk/midnight-js-*` (5.0.1) to `@midnightntwrk/midnight-js-*` (6.0.0)
- `records.ts`: a record without `tx` is cast to `FinalizedTxRead`, because stock Midnight.js 6.0.0 types `tx`
  as required. The value is unchanged, so Midnight.js itself accepts or refuses it at run time.
- `provider.ts`, `era.ts`: new option `zswapChainState`, which gives the state for spending a coin the contract holds
  (`../contract-coins.ts`). Without it the provider returns an empty state, as before.
