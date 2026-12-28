# Hello World — browser frontend

A minimal React dApp for the hello-world contract. It connects a Midnight
wallet, deploys a hello-world contract or joins an existing one, shows
the public `message` ledger field live, and calls `storeMessage`.

Everything Midnight-specific lives in [`src/midnight/`](src/midnight/). Each
file is the browser counterpart of a piece of the Node test harness in
[`../src/`](../src/):

| Browser (`src/midnight/`) | Node harness (`../src/`) | What changes |
|---|---|---|
| `contract.ts` | `../contract/index.ts` | Imports the generated contract JS directly; no `node:path` |
| `providers.ts` | `providers.ts`, `wallet.ts` | Wallet = the browser wallet via the DApp Connector; keys fetched over HTTP; wallet or local proving; in-memory private state |
| `hello-world-api.ts` | `test/hw.test.ts` | `deployContract` / `findDeployedContract` / `callTx.storeMessage`, plus a live `message$` stream |

It is the reference output of `npm run new:ui` (Vite, React 19, Tailwind v4,
shadcn), pinned to this repo's toolchain: `midnight-js-*` 7.0.0-rc.1 (Ledger 9),
`dapp-connector-api` 4.1.0, and Vite 6.4.6, which matches the hoisted root Vite
(see the root `AGENTS.md`). Everything except `hello-world-api.ts`,
`components/hello-world-panel.tsx`, `__tests__/message.test.ts` and this README
is rendered from `packages/mnkit/templates/ui/`. Edit those files there, not here. CI fails
if the two drift apart (see `AGENTS.md`).

## Prerequisites

- Chrome with a Midnight wallet extension. If several Midnight wallets
  are installed, pick one in the header.
- DUST in that wallet on the network you'll use, to pay fees.
- The compiled contract. From the repo root:
  ```bash
  npm run compile -w @midnight-ntwrk/example-hello-world
  ```

## Run

```bash
cd examples/hello-world/ui
npm run dev          # runs copy:zk, then Vite on http://localhost:5173
```

`copy:zk` copies `../contract/managed/hello-world/{keys,zkir}` into
`public/managed/hello-world/` (gitignored). `FetchZkConfigProvider` fetches
the prover key, verifier key and ZKIR from there. There's no `pre*`
hook: `dev` and `build` call `copy:zk` explicitly.

Then, in the page:

1. Choose the network your wallet is set to (`undeployed`, `preview`,
   `preprod` or `mainnet`) and click **Connect Wallet**. The requested network has to match
   the wallet's.
2. **Deploy new contract**, or paste an address and **Join**. The address is
   remembered per network, so a reload re-joins automatically.
3. Type a message and click **storeMessage**. The message card updates when the
   indexer reports the new state.

### Local devnet

```bash
cd examples/hello-world
npm run env:up      # node :9944, indexer :8088, proof server :6300 (network id `undeployed`)
```

Point the wallet at the local network (node `http://127.0.0.1:9944`, indexer
`http://127.0.0.1:8088/api/v4/graphql`, proof server `http://127.0.0.1:6300`).

A new wallet has no DUST, so its first deploy fails at balancing with
`Wallet.InsufficientFunds: could not balance dust`. The local devnet has no
faucet, and DUST can't be transferred. It accrues from NIGHT registered for DUST
generation, and whoever registers the NIGHT can name any DUST address as the
receiver. `fund:wallet` uses that:

```bash
# from the repo root (packages/fast-sync/scripts/fund-wallet.ts)
npm run fund:wallet <your mn_dust_undeployed1… address> [mn_addr_undeployed1… for some NIGHT too]
```

It sends NIGHT from the genesis wallet to a throwaway sponsor wallet, and the
sponsor registers it with *your* DUST address as receiver. DUST starts accruing
to your wallet within a few blocks; you don't need to do anything in the wallet.
While the balance is 0, the UI shows the command with your DUST address filled in. The UI reads every endpoint from the wallet's `getConfiguration()`,
so there's nothing to configure in the app itself.

### Preview / Preprod

Set the wallet to that network, get tNIGHT from the faucet, and let it generate
DUST. Pick the same network in the header.

### Mainnet

This UI opts into mainnet (`"networks": ["mainnet"]` in `new-ui.json`), so
`mainnet` is in the network picker. Before you use it:

- **It costs real DUST.** Deploy and every `storeMessage` pay fees in DUST. DUST
  is generated from NIGHT the wallet holds, and there is no faucet.
- **Everything is public and permanent.** The contract and every message you
  store stay on mainnet's ledger. Don't store anything you wouldn't publish.
- **Prove with the wallet** (the default), or with a proof server you run
  yourself. Never use a hosted proof server you don't control.
- **Use your own browser wallet.** Never use the repo's fast-sync or seeded test
  wallets (`.env.<network>`, `npm run wallets:new`) on mainnet.
- **Check the wallet's indexer.** The UI uses the indexer the wallet reports.
  The old `indexer.mainnet.midnight.network` host returns 410 Gone, so a wallet
  still set to it fails deploys with `Failed to fetch`. Fix it in the wallet's
  network settings.
- **Versions must match.** This UI is built against the repo's pinned
  toolchain (see the version matrix in the root `README.md`). If mainnet runs a
  different ledger or protocol version, transactions fail at proving or
  submission. That is fixed with a repo-wide version pass, not here.

Set your wallet to Mainnet, pick `mainnet` in the header, connect, deploy, then store a
message. Record what you ran under `mainnet` in `verification.json`.

## Proving: wallet vs local proof server

The **Proving** card switches how ZK proofs are generated. Changing it rebuilds
the providers and re-joins the contract.

- **Wallet proves** (default): `dappConnectorProofProvider` hands the circuit
  and key material to the wallet (`ConnectedAPI.getProvingProvider`), and the
  wallet generates the proof. There's nothing extra to run.
- **Local proof server**: `httpClientProofProvider` against a proof server you
  run yourself (`npm run proof:up` in `examples/hello-world`, default
  `http://127.0.0.1:6300`). This is the same setup as the Node test harness.

Don't point either mode at a proof server you don't control: the proof server
sees your circuit inputs.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | `copy:zk` + Vite dev server |
| `npm run build` | `copy:zk` + `tsc -b` + production build into `dist/` |
| `npm run typecheck` | `tsc -b` against the real SDK types |
| `npm run test:unit` | vitest (jsdom). Mocked wallet and proof providers; one test runs the real compiled circuit in memory to check `message$` decoding |

The UI deliberately has no `compile`, `test` or `test:local` script. Root
`npm run compile` / `npm test*` run on every workspace (`foreach --all`), and
the UI must not join CI's local-network runs.

## Gotchas found while wiring this up

- **`isomorphic-ws` in the browser.** `indexerPublicDataProvider` defaults its
  WebSocket to `ws.WebSocket` from `import * as ws from 'isomorphic-ws'`. The
  browser build of `isomorphic-ws` only has a default export, so that default
  is `undefined` once bundled. `providers.ts` passes `window.WebSocket`
  explicitly.
- **`optimizeDeps.exclude` must stay minimal.** Only
  `@midnightntwrk/ledger-v9`, `@midnightntwrk/onchain-runtime-v4` (the WASM
  packages) and `midnight-js-protocol` (which `export *`s the ledger) are
  excluded. Excluding `compact-runtime` too breaks
  its CommonJS `object-inspect` import in dev.
- **Several wallets.** `window.midnight` can hold more than one wallet (and
  Lace adds an `mnLace` alias). The first entry isn't necessarily the one
  you meant, so the UI lists them, defaults to your last pick (else the
  first found), and prefers no wallet vendor.
- **Unfunded wallets fail with an empty message.** Lace reports fee failures
  as an Effect `FiberFailure` whose top-level `message` is `""`. The real
  reason is in `cause.failure`. `src/lib/errors.ts` unwraps it.
- **Connector keys are Bech32m.** `getShieldedAddresses()` returns encoded
  keys; `providers.ts` normalizes them to hex with `parse*ToHex`.
