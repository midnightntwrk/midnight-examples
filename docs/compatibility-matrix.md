# Compatibility matrix sync

The docs site's
[compatibility matrix](https://docs.midnight.network/relnotes/support-matrix)
lists the component versions to use on each network. Its client rows follow
this repo's [`toolchain.json`](../toolchain.json).

## How syncing works

When a change to `toolchain.json` lands on `main`, the
[`sync-docs-matrix` workflow](../.github/workflows/sync-docs-matrix.yml) runs
[`scripts/sync-docs-matrix.mjs`](../scripts/sync-docs-matrix.mjs) against
[`midnightntwrk/midnight-docs`](https://github.com/midnightntwrk/midnight-docs).
It rewrites `docs/relnotes/support-matrix.json` (the docs' source of truth) and
the matching rows of the three tables in `docs/relnotes/support-matrix.mdx`,
then opens (or updates) one pull request there.

```
bump toolchain.json → PR merged to main → workflow opens a midnight-docs PR → docs team reviews and merges → published
```

| `toolchain.json` | Matrix row | Also written |
|---|---|---|
| `compact.cli` | Compact devtools | tag `compact-v<version>` |
| `compact.compiler`, `compact.language` | Compact toolchain | tag `compactc-v<version>`, "Language version" in the notes |
| `npm["compact-runtime"]` | Compact runtime | |
| `overrides["@midnightntwrk/onchain-runtime-v<N>"]` | On-chain runtime | npm package name and `(v<N>)` in the notes |
| `npm["wallet-sdk"]` | Wallet SDK | tag `@midnightntwrk/wallet-sdk@<version>` |
| `npm["midnight-js"]` | Midnight.js | tag `v<version>` |
| `npm["testkit-js"]` | testkit-js | tag `v<version>` |
| `npm["dapp-connector-api"]` | DApp Connector API | tag `v<version>` |
| `images["midnightntwrk/proof-server"]` | Proof server | tag `proof-server-<version>`, container tag |

- **All three network columns** (Preview, Preprod, Mainnet) get the same
  client versions. This repo's CI only runs on a local devnet, so the docs PR
  review is where someone confirms the versions work on each network.
- **Node and Indexer are never written.** They describe what each network
  runs, and this repo's node and indexer images are local-devnet pins. The PR
  body lists them for reference when they differ.
- **Compact JS and Platform JS** have no pin here, so they're left alone.
- **The On-chain runtime tag** names the ledger release (`ledger-9.1.0.2`),
  which `toolchain.json` doesn't record. When that version moves, the PR body
  asks for the tag to be fixed by hand.
- **Prose isn't touched.** The matrix page's intro, its Known incompatible
  combinations, and release notes stay with the docs team. The PR body has a
  checklist for them.
- The script edits both files line by line, so the docs' hand alignment
  survives. If a row, section or field it writes is missing, the run fails and
  opens no PR. A restructured docs page then needs a matching change to
  [`scripts/docs-matrix.mjs`](../scripts/docs-matrix.mjs).
- Every sync shares one docs branch, `sync/examples-toolchain`, so later bumps
  update the open docs PR.
- Auth is the `DOCS_SYNC_TOKEN` secret that the tutorial sync also uses (see
  [Tutorials](tutorials.md#how-syncing-works)).
- To re-run the sync, for example after the docs PR was closed by mistake,
  dispatch the workflow manually on `main`.

## Checking locally

```bash
git clone https://github.com/midnightntwrk/midnight-docs ../midnight-docs   # or pull an existing clone's main
node scripts/sync-docs-matrix.mjs --docs ../midnight-docs --check          # exits 1 if the matrix differs
node scripts/sync-docs-matrix.mjs --docs ../midnight-docs                  # write the changes
node --test scripts/docs-matrix.test.mjs                                   # unit tests
```
