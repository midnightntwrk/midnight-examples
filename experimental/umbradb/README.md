# UmbraDB as the indexer

Runs five of the examples against [UmbraDB](https://github.com/midnightntwrk/umbradb), a REST and WebSocket indexer with
private wallet sync, instead of the GraphQL indexer. It is an experiment on Preprod with stock Midnight.js 6.0.0.
Nothing here is used unless `MIDNIGHT_UMBRADB_URL` is set.

| Path | What it is |
|---|---|
| `provider/` | UmbraDB's own Midnight.js provider, copied and adapted to 6.0.0 (see `provider/SOURCE.md`) |
| `contract-coins.ts` | Lets a contract spend shielded coins it holds, which that provider can't do |
| `wallet.ts` | Builds the example wallets on UmbraDB's wallet sync package |
| `fetch.ts` | Retries dropped reads |
| `scripts/` | Read-only checks: wallet balances, and spending a tip jar's coins without sending |

## Results (Preprod, 29 December 2026)

| Example | Passed | Needs |
|---|---|---|
| `hello-world` | 2/2 | The extra join check fails, see below |
| `battleship` | 12/12 | |
| `private-tip-jar` | 10/10 | `contract-coins.ts`, waits |
| `token-transfers` | 10/10 | `contract-coins.ts` for `sendShieldedToUser`, waits |
| `shielded-chips` | 30/30 | `contract-coins.ts`, waits |

## Known problems

- **New coins are late.** They appear 17 to 24 seconds after the wallet says it is synced. DUST change seems to be late
  too, so a transaction sent straight after another can fail to pay its fee. The waits below cover both.
- **Joining a contract from a fresh provider fails** on stock Midnight.js 6.0.0, because UmbraDB's record has no `tx`.
- `contract-coins.ts` uses internal files of the wallet package and reads every coin the contract ever received.

UmbraDB lists these gaps in https://github.com/midnightntwrk/umbradb/issues/230.

## Run it

Put this in `.env.custom.umbradb` at the repo root (gitignored), with funded Preprod wallets:

```sh
MIDNIGHT_UMBRADB_URL=https://preprod.umbradb.com
MIDNIGHT_NETWORK_ID=preprod
MIDNIGHT_NODE=https://rpc.preprod.shielded.tools
MIDNIGHT_NODE_WS=wss://rpc.preprod.shielded.tools
# A closed port, so a leftover call to a GraphQL indexer fails instead of passing unnoticed.
MIDNIGHT_INDEXER=http://127.0.0.1:9/api/v4/graphql
MIDNIGHT_INDEXER_WS=ws://127.0.0.1:9/api/v4/graphql/ws
MIDNIGHT_CUSTOM_ALICE_SEED=
MIDNIGHT_CUSTOM_BOB_SEED=
MIDNIGHT_CUSTOM_CHARLIE_SEED=
```

Then, from the example's folder, one example at a time because they share wallets:

```sh
npm run proof:up
MIDNIGHT_ENV_FILE=.env.custom.umbradb npm run test:custom
npm run proof:down
```

For `private-tip-jar`, `token-transfers` and `shielded-chips`, add `MIDNIGHT_UMBRADB_SETTLE_MS=30000`. It turns on the
waits.

The offline tests need no network: `cd experimental/umbradb && npx vitest run`.
