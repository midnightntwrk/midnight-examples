# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `examples/voting`: anonymous, allow-listed yes / no / abstain voting with one transaction per voter, for MIP and MPS votes. Voters prove membership of a Merkle voter list and publish a per-proposal nullifier with a hiding commitment, plus a copy of the ballot encrypted to the admin keys (X25519 + XChaCha20-Poly1305). After voting closes, the admin decrypts the ballots and calls a permissionless `count`, which is checked against each commitment. Includes an admin/voter CLI (`npm run vote`).

### Changed

- `examples/shielded-chips`: `npm test`, `npm run test:local` and CI run a new short suite, `src/test/shielded-chips.test.ts`, that does each shielded-token operation once (about 4 minutes locally instead of 9). The existing `roulette.test.ts` and `privacy.test.ts` are the full suite, `npm run test:full`, which CI doesn't run.
- The local devnet (`compose.yml`) in every example and in the mnkit template runs node 2.1.300 and indexer 4.4.200 (from 2.1.101 and 4.4.101). Node 2.1.300 is the release Mainnet and Preprod run; it needs indexer 4.4.200 or later. The proof server stays on 9.0.2. If you have a devnet running, recreate it: `npm run env:down`, then `npm run env:up`.
- Compact compiler 0.37.0 (language 0.29, Compact runtime 0.22.0), Midnight.js and testkit-js 6.0.0, and `dapp-connector-api` 4.1.0 for the examples, their UIs, mnkit and its templates, and the `mnkit-*` runtime packages, so there is one set of pins in `toolchain.json` again. Midnight.js 6 is published only under `@midnightntwrk`, so Midnight.js, testkit-js and `dapp-connector-api` move to that scope; `@midnight-ntwrk/compact-runtime` keeps the old scope, the import compactc 0.37 emits. Every contract is recompiled: Midnight.js 6 refuses runtime-0.21 artefacts, and a recompile can change verifier keys. Vitest's baseline moves to 5.1.2.
- Toolchain moved to the Release 1 1.1-patch: Compact compiler 0.36.1 (language 0.28, Compact runtime 0.21.0), Midnight.js and testkit-js 5.0.1, wallet SDK 2.0.1, `wallet-sdk-address-format` 4.0.1, proof server 9.0.2, and overrides `ledger-v9` 1.0.2, `onchain-runtime-v4` 4.0.2 and `zkir-v3` 3.2.1. The patch fixes contract calls that write a held shielded coin back (`Custom error: 104`, [midnight-ledger issue 839](https://github.com/midnightntwrk/midnight-ledger/issues/839)) and calls paid with a single DUST spend (`OutsideTimeToDismiss`, [midnight-ledger issue 838](https://github.com/midnightntwrk/midnight-ledger/issues/838)). No contract source changes; recompiling with 0.36.1 leaves the generated keys valid. `experimental/q2-ledger9` moves to the same stack.
- `examples/token-transfers` uses `nativeToken()` for NIGHT and `sendImmediateShielded` to send a coin minted in the same call, in place of `default<Bytes<32>>` and a hand-built `QualifiedShieldedCoinInfo`. The circuits compile the same, so the prover and verifier keys don't change.

### Removed

- `examples/secret-message`: the example was too thin to justify its own devnet suite and CI slot. Its rows are gone from the README, `docs/patterns.md` and the CI matrix.
- Pre-seed fast sync: the `preseed/` bundles, `npm run preseed:cut`, `FAST-SYNC.md` and the `_BIRTHDAY` lines that `npm run wallets:new` wrote. It was off on Ledger 9 (wallet SDK 2 changed the snapshot format it rewrote), and the Preview bundle came from the chain before the 6 November reset, which made `wallets:new` fail on Preview ([issue 91](https://github.com/midnightntwrk/midnight-examples/issues/91)). Saved wallet state and `skipLedgerV8DustHistory` keep remote syncs short.
- `@midnight-ntwrk/midnight-js-network-id` and every `setNetworkId()` call, from the examples, their UIs, the mnkit templates, `@midnightntwrk/mnkit-wallet` (no longer a peer dependency) and `toolchain.json`. Midnight.js 5.0.0 doesn't read the global network ID; the providers take `config.networkId`.

### Fixed

- The examples' `src/wallet.ts` counts only NIGHT when it checks that a wallet is funded on a remote network. Before, any unshielded token passed, so a wallet with another token and no NIGHT got no faucet prompt, and then failed or waited for DUST until it timed out ([issue 184](https://github.com/midnightntwrk/midnight-examples/issues/184)).
- `examples/silent-auction` enforces its reserve price. `claimWin` now needs the reserve to be revealed and the highest bid to meet it; before, the high bidder could claim below the reserve. `revealWin` moves to a new `REVEALED` state, so it runs once, and returns the NFT along with the deposit when the auction doesn't sell. The `revealWin` and `claimWin` circuits change, so their prover and verifier keys change: redeploy rather than pointing new code at an existing contract ([issue 165](https://github.com/midnightntwrk/midnight-examples/issues/165)).
- `examples/leaderboard`: the UI's "✓ yours" tags are kept per contract, so an entry proven on one leaderboard no longer shows as yours on the next one you join or deploy. The error for a failed ownership proof now reads `This entry was not made with this browser's key.`, because the key lives in the browser's `localStorage`, not in the wallet. The README, the API tutorial and the network test's header said the local devnet wasn't on Ledger 9; `npm run test:local` passes on it, so they give the local commands first. Comments and tutorial prose that named Midnight.js 5 name Midnight.js 6, the pinned version.
- `examples/leaderboard` turns on the wallet SDK's `skipLedgerV8DustHistory`, as the other examples do, so a new wallet's first sync on preprod skips the Ledger 8 DUST history (about 6 minutes instead of about 70). It was added on its own branch and missed the change that turned it on everywhere else.
- Saved wallet state (`.wallet-state/`) is checked before it is restored: each save records the indexer's host and its tip (height and block hash), and a state from another indexer, or from a chain that was reset since (Preview kept its genesis hash through the 6 November reset), is not restored, so that wallet syncs from genesis. Files saved before this change are restored once and stamped on their next save ([issue 91](https://github.com/midnightntwrk/midnight-examples/issues/91)).
- `examples/shielded-chips`: the "Alice burns from the treasury" end-to-end test runs again. It was skipped on Ledger 9 because the node rejected `burnFromTreasury` with `Custom error: 104` ([midnight-ledger issue 839](https://github.com/midnightntwrk/midnight-ledger/issues/839)); the 1.1-patch's ledger-v9 1.0.2 fixes that on the client side, and the test passes on Preview.
- `examples/zk-loan`: the Schnorr verifier's `response` is a `JubjubScalar` now, so the generated witness type check rejects `s + order` (the old `response as JubjubScalar` cast reduced it back to `s`); signers must reduce `s` mod the order. The challenge quotient bound is tight: `q < 115`, or `q == 115` with the remainder below `P - 115 * 2^248`. With `q < 116` about 0.06% of challenge hashes had two accepted `(q, r)` pairs. Three simulator tests cover it, and the tutorials match the code. `requestLoan`'s circuit changes, so its prover and verifier keys change: redeploy rather than pointing a rebuilt UI at an existing contract.

### Security

- Vite 6.4.6 (from 6.4.5) for the examples, their UIs, the `mnkit-*` packages and the mnkit templates, and 8.4.2 (from 8.3.4) for the copy `vite-node` installs. Both fix [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), remote code execution through a dev server exposed to the network with `--host` or `server.host`. No script or config here exposes it.

## mnkit 0.2.1 (2026-12-28)

Fixes for `mnkit` and its runtime packages. Update mnkit in your project and upgrade it: `npm install --save-dev mnkit@latest && npx mnkit upgrade`. `npm update` alone brings the funding fix, but not the rest.

Preprod still goes through Blockfrost in this version, and Blockfrost closes its Midnight Preprod service on 30 December 2026. From then on `test:preprod`, `deploy:preprod` and `doctor:preprod` don't work until a later mnkit release moves preprod to another provider ([issue 175](https://github.com/midnightntwrk/midnight-examples/issues/175)). Local and Preview are not affected.

### Changed

- The local devnet (`compose.yml`) runs node 2.1.300 and indexer 4.4.200 (from 2.1.101 and 4.4.101). If you have a devnet running, recreate it: `npm run env:down`, then `npm run env:up`.
- `mnkit add ui` writes jsdom 29 (from 26) for the UI's unit tests.

### Fixed

- On a remote network, `@midnightntwrk/mnkit-wallet` (`startWallet`, `waitForNightThenDust`) counts only NIGHT when it checks that a wallet is funded. Before, any unshielded token passed, so a wallet with another token and no NIGHT got no faucet prompt, and then failed or waited for DUST until it timed out ([issue 184](https://github.com/midnightntwrk/midnight-examples/issues/184)).
- `mnkit init` no longer puts a Midnight Foundation license header on your project's TypeScript files. `mnkit upgrade` takes that exact header off the files of a project made with an earlier mnkit, including your contracts' helpers and tests; any other header stays ([issue 162](https://github.com/midnightntwrk/midnight-examples/issues/162)).

### Security

- Vite 6.4.6 (from 6.4.5) in generated projects and their UIs, for [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), and jsdom 29 in the UI, for CVE-2026-133245 in parse5.

## mnkit 0.2.0 (2026-12-13)

The first npm release of `mnkit` and its runtime packages `@midnightntwrk/mnkit-wallet`, `@midnightntwrk/mnkit-sim` and `@midnightntwrk/mnkit-coins`. All four share one version. The release candidates `0.2.0-rc.2` through `0.2.0-rc.5` went to the `next` dist-tag first; `0.2.0-rc.1` was never published. 0.2.0 is the first version on `latest`.

### Added

- `mnkit init <dir>` scaffolds a standalone npm project around your own Compact contract, with an `mnkit.json` manifest that makes it upgradable.
- `mnkit compile` compiles every contract with the pinned compiler, installing the pinned compiler or Compact CLI when it's missing (`--no-install` opts out).
- `mnkit derive` fills the generated stub regions from the compiled contract.
- `mnkit validate` runs the local-network tests end to end: compile, network up, wait for DUST, `test:local`, network down.
  `--reuse-net` skips the network and DUST steps on a network a `--keep-net` run left up, and `--files <a,b>` runs only those test files; the JSON report (`--report`) lists each test file's result.
- Design-card helpers: `cardWitnesses` (whether the card's Witnesses section declares any) and `reviewMark` (its `Reviewed-by: <who>, <YYYY-MM-DD>` line) in the spec lint, and `skeletonCard` (the template card for a project not scaffolded yet) in the scaffold library.
- `mnkit deploy [name]` deploys to local, preview or preprod without the UI, and records the address in `deployments/<network>.json`.
- `mnkit doctor` checks the machine, and with `--network <net>` checks the network's node, indexer and proof server.
- `mnkit add ui` adds a browser UI as a workspace, and `mnkit add contract <name>` adds another contract.
- `mnkit upgrade` moves a project to the current templates and toolchain with a three-way merge (`--check`, `--force`).
- `@midnightntwrk/mnkit-wallet` (`MidnightWalletProvider`, wallet state saved after each sync on a remote network and restored on the next build, `fundWallet`, `waitForDust`), `@midnightntwrk/mnkit-sim` and `@midnightntwrk/mnkit-coins`.
- `startWallet(logger, env, { network, role, faucet, syncTimeoutMs })` in `@midnightntwrk/mnkit-wallet` and the template's `src/wallet.ts` builds, starts and syncs a wallet, and on a remote network waits until it is funded. The template devnet test uses it, and its comment shows the two lines a second wallet takes. `private-tip-jar`, `shielded-chips` and `leaderboard` use it in place of their own copies of `buildWallet(role)`, and `private-tip-jar` reads token coins and balances with the `coins.ts` helpers ([issue 13](https://github.com/midnightntwrk/midnight-examples/issues/13)).
- The template sim test deploys as an explicit `DEPLOYER_COIN_PK`, so a constructor that records its caller as owner has a known key to check. `mnkit derive` notes pure circuits in both tests: the sim test says to call `pureCircuits.<name>(...)` directly, and the devnet test names them and says they are tested in memory only. A second contract still gets no in-memory stubs, and one with its own witnesses is still wired by hand; both are listed as deliberate gaps ([issue 15](https://github.com/midnightntwrk/midnight-examples/issues/15)).
- The template's `src/wallet.ts` and `@midnightntwrk/mnkit-wallet` (`MidnightWalletProvider.build`, `assembleWallet`) turn on the wallet SDK's `skipLedgerV8DustHistory`, as the examples do, so a new wallet's first sync on preprod or preview skips the Ledger 8 DUST history (about 6 minutes on preprod instead of about 70). A restored wallet and a local devnet are unaffected.

### Toolchain

- Generated projects are on the Ledger 9 stack: Compact compiler 0.37.0 (language 0.29, Compact runtime 0.22.0), Midnight.js 6.0.0 and testkit-js 6.0.0 under `@midnightntwrk`, `@midnightntwrk/dapp-connector-api` 4.1.0, wallet SDK 2.0.1 (`@midnightntwrk/wallet-sdk`), proof server 9.0.2. The examples, their UIs and mnkit share one set of pins in `toolchain.json`.
- From 0.2.0-rc.3, a project made with 0.2.0-rc.2 (compiler 0.36.1, Midnight.js 5.0.1 under `@midnight-ntwrk`) needs a hand migration: `mnkit upgrade` doesn't rename the Midnight.js scope. Replace `@midnight-ntwrk/midnight-js-*`, `@midnight-ntwrk/testkit-js` and `@midnight-ntwrk/dapp-connector-api` with their `@midnightntwrk/` names in `package.json` and in your imports, change your contracts' pragma to `language_version 0.29`, then run `mnkit upgrade` and `mnkit compile`.
- Pre-seed fast sync is removed from `@midnightntwrk/mnkit-wallet`: `MidnightWalletProvider.build` and `assembleWallet` no longer take a `fastSync` option, `resolveWallet` no longer returns one or reads `_BIRTHDAY`, and `getOrCreateTestWallet` no longer takes or records a chain tip. `isSeedable`, `preSeedNewWallet`, `findReferenceRoot`, `loadReferenceBundle`, `readReferenceBundle` and `checkChainIdentity` are gone. Saved wallet state is checked against the chain before it is restored; `readChainStamp` and `checkChainStamp` are exported for the same check elsewhere.
- The local devnet (`compose.yml`) runs node 2.1.101 and indexer 4.4.101, so `mnkit validate` and the other local-network steps work on Ledger 9.

### Fixed

- A project fresh from `mnkit init` typechecks again (0.2.0-rc.4, [issue 148](https://github.com/midnightntwrk/midnight-examples/issues/148)). Its contract has no circuits yet, and Midnight.js 6 then types its providers with no circuit ids, which `MidnightProviders<any>` doesn't satisfy, so `deployContract` fell through to the Ledger 8 overload and `npm run typecheck` (and `validate`) failed in the devnet test. The template's devnet test and the deploy tests `mnkit derive` writes for other contracts narrow the providers to `Ledger9ContractProviders<Contract>`; the deploy options are still checked against the contract. `scripts/mnkit-e2e.sh` now typechecks and runs `test:sim` on a bare project, and on one with a second contract without circuits, before the fixtures.
- `mnkit add ui` stops before it writes `ui/` when npm is 11.2.0 through 11.17.x (0.2.0-rc.5, [issue 151](https://github.com/midnightntwrk/midnight-examples/issues/151)). Those npm releases skip the project's overrides when they install a workspace, so `ui/` got `@swc/core` 1.16 under `vite-plugin-top-level-await` and `npm run build --workspace ui` failed with ``missing field `type` ``. npm 10, 11.0, 11.1 and 11.18 or later are fine; the fix is in [npm/cli PR 9673](https://github.com/npm/cli/pull/9673). `scripts/mnkit-e2e.sh` now checks the `@swc/core` and `uuid` versions the plugin gets.
- `mnkit add ui` on a contract with no proof-needing circuits says to add an exported circuit, instead of sending you to `npm run compile`, which writes no keys for it (0.2.0-rc.5, [issue 150](https://github.com/midnightntwrk/midnight-examples/issues/150)).
