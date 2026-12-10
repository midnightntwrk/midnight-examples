<!-- @if monorepo -->
# AGENTS.md — generated browser UIs (`npm run new:ui`)

Instructions for agents adding or changing a browser frontend for an example in
this repo. Every generated UI runs its example's existing contract and
test-suite calls in the browser behind a Midnight wallet. For how to run this
one (`examples/__name__/ui`), see `README.md` next to this file.

This file is template-owned. Its source is `packages/mnkit/templates/ui/AGENTS.md`, and
every generated UI gets an identical copy. Edit the template, then run
`npm run new:ui -- --sync-all`.

<!-- @endif -->
<!-- @if standalone -->
# AGENTS.md — this project's browser UI (`mnkit add ui`)

Instructions for agents changing this project's browser frontend. The UI runs
the project's contract and the same midnight-js calls as its Node tests, in
the browser behind a Midnight wallet. For how to run it, see `README.md` next
to this file.

This file is template-owned: `mnkit upgrade` replaces it unless you have
edited it.

<!-- @endif -->
**Verified against:** `midnight-js-*` 6.0.0 (Ledger 9),
`@midnightntwrk/dapp-connector-api` 4.1.0, Vite 6.4.5, vitest 5, React 19,
Node 22: typecheck, unit tests and build. The UIs have been tested in a
browser with a wallet on Ledger 9 with Midnight.js 5, not yet with 6; `VERIFIED.md` records which steps were
verified step by step (those entries predate Ledger 9).

<!-- @if monorepo -->
## Quick recipe

```bash
nvm use                             # Node 22 or newer (.nvmrc pins 22); the generator refuses older
npm run new:ui -- <name> --dry-run  # preview: forms, TODOs, storage, ⚠ lines
npm run new:ui -- <name> [--private-state memory|persistent]
npm install                             # commit the package-lock.json it writes
npm run typecheck -w @midnight-ntwrk/example-<name>-ui
npm run test:unit -w @midnight-ntwrk/example-<name>-ui
npm run build -w @midnight-ntwrk/example-<name>-ui
```

- **Your code goes in the seed files only** (§3):
  `src/midnight/<name>-api.ts`, `src/components/<name>-panel.tsx`,
  `src/__tests__/<name>-circuits.test.ts`, `README.md`, and
  `verification.json`. Everything else is template-owned (§2), and CI fails
  if an example's copy drifts.
- **Generic changes go in `packages/mnkit/templates/ui/`**, then `npm run new:ui -- --sync-all`.
- **Don't** scaffold with `/midnight-dapp-dev:init`, copy another UI, or use
  `examples/zk-loan/ui` as a reference (it's hand-built and not
  authoritative). Check what you reuse against the installed types in
  `node_modules`.
- **Before you claim it works:** run the verification checklist at the end
  of this file. Record the steps CI can't run (browser, wallet, preprod) in
  `ui/verification.json`, then `--sync`. The status of every UI is in
  `packages/mnkit/templates/ui/VERIFIED.md`; don't claim more than it says.

## Worked examples

- `examples/hello-world/ui`: no witnesses.
- `examples/calculator/ui`: a witness, custom forms.
- `examples/battleship/ui`: constructor args, a private-state factory with
  arguments, persistent private state, two roles, and a pure circuit used to
  find "which seat am I".
- `examples/private-party/ui`: **no witnesses, but a private state anyway**
  (the secret is passed to every circuit as an argument), `UserAddress`
  arguments filled from the wallet, unshielded NIGHT paid in and out, and
  role/identity derived without a pure circuit.
- `examples/token-transfers/ui`: **no ledger at all** (every circuit moves
  tokens), so `<WalletBalancesCard>` replaces the ledger readout. Most
  circuits use the generic forms, including a `shieldedCoin` picker fed by
  earlier results. The two mints get small forms that generate a fresh nonce.
  The circuits test asserts on each call's `Effects`.

<!-- @endif -->
<!-- @if standalone -->
## Quick recipe

```bash
npx mnkit add ui --dry-run               # preview: forms, TODOs, storage, ⚠ lines
npx mnkit add ui [--private-state memory|persistent]
npm run typecheck --workspace ui
npm run test:unit --workspace ui
npm run build --workspace ui
```

- **Your code goes in the seed files only** (§3):
  `src/midnight/<name>-api.ts`, `src/components/<name>-panel.tsx`,
  `src/__tests__/<name>-circuits.test.ts` and `README.md`. Everything else is
  template-owned (§2).
- **Don't** scaffold with `/midnight-dapp-dev:init` or copy another UI. Check
  what you reuse against the installed types in `node_modules`.
- **Before you claim it works:** run the verification checklist at the end
  of this file, and report which steps you ran.

<!-- @endif -->
## The core idea

An example's Node test harness already contains every Midnight call the UI
needs. The UI reuses the same **contract** and the same **midnight-js calls**,
and swaps only the **providers** for browser versions:

<!-- @if monorepo -->
| Piece | Node harness (`examples/<name>/src/`) | Browser (`ui/src/midnight/`) |
<!-- @endif -->
<!-- @if standalone -->
| Piece | Node harness (`src/`) | Browser (`ui/src/midnight/`) |
<!-- @endif -->
|---|---|---|
| Compiled contract | `contract/index.ts` (uses `node:path`) | `contract.ts`: imports `contract/managed/<name>/contract/index.js` directly |
| Public data | `indexerPublicDataProvider(config…)` | same, URIs from the wallet's `getConfiguration()`, **plus `window.WebSocket`** |
| ZK config | `NodeZkConfigProvider(zkConfigPath)` | `FetchZkConfigProvider(origin + "/managed/<name>")` |
| Proofs | `httpClientProofProvider(proofServer)` | `dappConnectorProofProvider(api, zk, CostModel.initialCostModel())` or `httpClientProofProvider` (user toggle) |
| Wallet/submit | wallet-sdk `WalletFacade` | DApp Connector: `balanceUnsealedTransaction` + `submitTransaction` (hex) |
| Private state | `levelPrivateStateProvider` (disk) | `--private-state persistent`: the same `levelPrivateStateProvider` on IndexedDB, behind a passphrase; `memory`: `inMemoryPrivateStateProvider` (lost on reload) |
| Contract calls | `deployContract` / `submitCallTx` in `test/*.test.ts` | the same calls in `<name>-api.ts` |

If the test suite passes, the contract side is right. Most UI bugs are in the
provider swap and the bundler, not in contract calls.

## Recipe in detail

<!-- @if monorepo -->
UIs are scaffolded by a script, not by hand. It is **phase 2**, after
`npm run new:example` (phase 1). Run it once the example's in-memory gate passes
(`typecheck`, `test:sim`, `npm run spec:lint`): it reads the compiled output, and
`new:ui` refuses to create a UI without that gate's stamp for the current
sources (`.gates/sim.json`, written by `npm run pipeline`). The devnet suite runs
in the background meanwhile and must pass before the UI is called done. The
commands are in the quick recipe above; `--contract <managed-dir>` picks one
contract when an example compiles several.

The root `workspaces` glob already includes `examples/*/ui`, so no root
`package.json` change is needed.

<!-- @endif -->
<!-- @if standalone -->
`mnkit add ui` scaffolds the UI, not a human. Run it once the contract
compiles with its proving keys (`npm run compile`, not `compile:fast`) and the
in-memory gate passes: `add ui` runs `typecheck` and `test:sim` first and
refuses on a failure (`--skip-gate` skips that). The devnet suite
(`npm run validate`) must also pass before the UI is called done.
`--contract <managed-dir>` picks one contract when the project compiles
several.

`add ui` adds `ui` to the root `package.json` `workspaces` and runs
`npm install` at the root (`--skip-install` skips it).

<!-- @endif -->
### 1. What the generator derives, and from where

It never works from memory. Its only inputs are the compiled contract, the
witnesses file and the contract source:

| Input | Used for |
|---|---|
| `contract/managed/<c>/compiler/contract-info.json` | provable circuits (union type, one `callTx` wrapper each), their argument types (the panel's generic forms), exported ledger fields, whether witnesses exist |
| `contract/managed/<c>/contract/index.d.ts` | whether the constructor takes arguments, and its parameter list (named in the TODOs) |
| `contract/witnesses.ts` | the `create<X>PrivateState` factory and its parameters (it aborts if the file imports `node:*`). Read **even when the contract declares no witnesses**: a contract can take its secrets as circuit arguments (private-party), and the UI still has to keep them |
| `contract-info.json` `ledger[].storage` / `.type` | the typed ledger readout: enum member names, Set/List/Map contents |
| `contract/<c>.compact` (else every `contract/*.compact`) | only which token operations it calls (`mint*Token`, `send*`/`receive*` for both shielded and unshielded tokens, `unshieldedBalance*`), for the circuits-test hints and the ⚠ lines in §3 |

The create-time choices, `--contract` and `--private-state`, are written to
<!-- @if monorepo -->
`ui/new-ui.json`. `--check` and `--sync` read them back, so they re-render
exactly what was created (CI runs `--check` with no flags). To change a
choice, edit `new-ui.json` and `--sync`.
<!-- @endif -->
<!-- @if standalone -->
`ui/new-ui.json`. `npx mnkit upgrade` reads them back, so it re-renders
exactly what was created. To change a choice, edit `new-ui.json` and run
`npx mnkit upgrade`.
<!-- @endif -->

`--private-state` defaults to `persistent` when the private-state factory
takes arguments (per-user values such as a secret key), with or without
witnesses, and to `memory` otherwise. Pass it explicitly when that heuristic
is wrong for your contract. Check the create summary: it prints the factory
it found and the storage it chose.

<!-- @if monorepo -->
It refuses to run when:
- the example doesn't exist
- nothing is compiled
- `ui/` already exists
- more than one contract is compiled and `--contract` isn't given (e.g.
  `shielded-chips`). The generator renders one contract, the primary; wire
  the others in the seed files (see §5).
- the running Node is older than the root `engines.node` (22). npm doesn't
  enforce `engines`; run `nvm use` first. The UI's `copy:zk` (the first step
  of `dev` and `build`) has the same guard.

**Preview first:** `npm run new:ui -- <name> --dry-run [flags]` prints the same
summary and writes nothing (it works even when `ui/` exists). Use it to
choose `--private-state` before creating, because create refuses to overwrite
`ui/`.

<!-- @endif -->
<!-- @if standalone -->
It refuses to run when:
- nothing is compiled, or the primary contract has no proving keys
- `ui/` already exists
- more than one contract is compiled and `--contract` isn't given. The
  generator renders one contract, the primary; wire the others in the seed
  files (see §5).
- `typecheck` or `test:sim` fails (unless `--skip-gate`)

**Preview first:** `npx mnkit add ui --dry-run [flags]` prints the same
summary and writes nothing. Use it to choose `--private-state` before
creating, because `add ui` refuses to overwrite `ui/`.

<!-- @endif -->
Read its summary. It prints the circuits, which ones get generic forms, the
ledger fields, and the private-state factory and storage it chose. Then it
prints a `⚠` line for anything left to you: constructor args, secret or
one-time arguments, arguments with no generic input, `ShieldedCoinInfo`
arguments (their picker needs a circuit that returns coins), balance checks
and token movements.

<!-- @if monorepo -->
Create also writes `ui/verification.json` with every step `not-run`, and
adds the UI's row to `packages/mnkit/templates/ui/VERIFIED.md`.

<!-- @endif -->
<!-- @if standalone -->
<!-- @endif -->
<!-- @if monorepo -->
### 2. Template-owned files: don't edit them in an example

Everything except the seed files below comes from `packages/mnkit/templates/ui/`, rendered by
name substitution. This covers configs, providers, wallet context, hooks,
`lib/` (including `circuit-args.ts`, `ledger-format.ts`, `addresses.ts`,
`coin-book.ts` and `tokens.ts`), generic components (including
`deployment-card.tsx`, `circuit-form.tsx`, `wallet-balances-card.tsx`,
`passphrase-card.tsx` and `hooks/use-deployment.ts`), `midnight/contract.ts`,
`midnight/providers.ts`, `midnight/private-state.ts`, the generic tests and
this `AGENTS.md`.
<!-- @endif -->
<!-- @if standalone -->
### 2. Template-owned files: don't edit them

Everything except the seed files below comes from mnkit's UI template,
rendered from the compiled contract. This covers configs, providers, wallet context, hooks,
`lib/` (including `circuit-args.ts`, `ledger-format.ts`, `addresses.ts`,
`coin-book.ts` and `tokens.ts`), generic components (including
`deployment-card.tsx`, `circuit-form.tsx`, `wallet-balances-card.tsx`,
`passphrase-card.tsx` and `hooks/use-deployment.ts`), `midnight/contract.ts`,
`midnight/providers.ts`, `midnight/private-state.ts`, the generic tests and
this `AGENTS.md`.
<!-- @endif -->

<!-- @if monorepo -->
- `ui/.template-files` lists the template-owned files as of the last create or
  sync. Don't edit it. `ui/new-ui.json` holds the create-time choices (see
  §1); edit it only to change one, then `--sync`.
- CI runs `npm run new:ui -- <name> --check` for every generated UI (found by
  `new-ui.json`), then typecheck,
  unit tests and a production build. `--check` fails when an example's copy
  differs from the template, when `.template-files` is missing or out of date,
  or when a file the template no longer has is still present. `--sync` fixes
  the last two, deleting the stale files. `--check` also validates every
  `verification.json` and fails when the table in `packages/mnkit/templates/ui/VERIFIED.md`
  is stale (see the Verification checklist).
- To change generic UI behaviour, edit `packages/mnkit/templates/ui/`. Then run
  `npm run new:ui -- --sync-all`. It syncs **every** generated UI, including one you
  created earlier in the same change. If a UI's `package.json` changed, it
  then runs `npm install`; commit the `package-lock.json` it writes. Review the
  `git diff`. `npm run new:ui -- --check-all` is the local equivalent of CI's drift
  check, plus `npm ci --dry-run`.
- If a change is truly example-specific, it belongs in a seed file, not in a
  template-owned one.

<!-- @endif -->
<!-- @if standalone -->
- `mnkit.json` records a hash of every template-owned file. `mnkit upgrade`
  re-renders them for a newer mnkit, and replaces each one you haven't
  edited. One you edited is left alone, with the new version written next to
  it as `<file>.mnkit-new` to merge by hand.
- `ui/new-ui.json` holds the create-time choices (see §1); upgrade reads
  them back.
- Put a change that is specific to this project in a seed file, not in a
  template-owned one, so upgrades keep reaching the rest.

<!-- @endif -->
`midnight/contract.ts` is generated per contract:
- circuit union
- `PRIVATE_STATE_ID` and `PRIVATE_STATE_STORAGE` (`"memory"` or `"persistent"`)
- private-state type and `createInitialPrivateState`
- `withVacantWitnesses` or `withWitnesses(witnesses)`
- re-exports `pureCircuits` (they run locally, with no proof and no tx)

It is still template-owned, because every value in it comes from the compiled
contract. `providers.ts` keeps the parts that cost debugging time:
- the explicit `window.WebSocket`
- `parse{Coin,Enc}PublicKeyToHex`
- the hex round-trip through `Transaction.deserialize("signature","proof","binding", …)`
- `tx.identifiers()[0]` for the tx id

### 3. Seed files: yours to edit

<!-- @if monorepo -->
These are generated once as a working starting point. `--check` and `--sync`
don't rewrite them (they only validate `verification.json`).

<!-- @endif -->
<!-- @if standalone -->
These are generated once as a working starting point. `mnkit upgrade`
never rewrites them.
<!-- @endif -->
- **`src/midnight/<name>-api.ts`:**
  - `deploy<Name>` / `join<Name>`
  - one typed wrapper per provable circuit
    (`(contract, ...args: CircuitArgs<"<c>">)`, the circuit's own parameters
    minus its `CircuitContext`)
  - `ledger$`, the whole decoded `Ledger` as an observable

  Add projections (hello-world adds `message$`, calculator `result$`) and
  match each step of `src/test/*.test.ts`.

  `join<Name>` reuses the private state already stored for that address, and
  only builds a fresh one when there is none (see "Rejoining" in §5). When
  the factory takes arguments, `join<Name>` takes a *factory*
  (`() => PrivateState`) rather than a value, because a fresh state may mean a
  fresh secret key, and that should only happen once.
- **`src/components/<name>-panel.tsx`:** `<DeploymentCard>` (step 1), a
  typed ledger readout (`lib/ledger-format.ts`: enum names, collection
  contents), and one generic `<CircuitForm>` per circuit. A contract with no
  exported ledger fields gets no readout, and its api file gets no `ledger$`.
  A contract that moves tokens gets `<WalletBalancesCard>` (below).
  - **Supported argument types:** Uint, Field, Boolean, `Opaque<"string">`,
    Bytes, Enum, the stdlib `UserAddress`, `ZswapCoinPublicKey` and
    `ShieldedCoinInfo`, and aliases of those (see the table in
    `lib/circuit-args.ts`).
  - **`UserAddress` fields** take an `mn_addr_…` or 64 hex characters. A
    **Use my address** button fills in the wallet's own unshielded address
    (`walletUserAddress` in the template-owned `lib/addresses.ts`).
  - **`ZswapCoinPublicKey` fields** (a shielded recipient) take an
    `mn_shield-cpk_…` or 64 hex characters, and **Use my key** fills in the
    wallet's own coin public key (`walletCoinPublicKey`). Use these helpers in
    purpose-built UI too, rather than making users paste addresses. Inside
    the api file, `encodeCoinPublicKey(providers.walletProvider.getCoinPublicKey())`
    gives the same bytes without a wallet round trip (token-transfers'
    `myCoinPublicKey`).
  - **`ShieldedCoinInfo` fields** can't be typed in: the coin has to exist.
    The field is a picker over the coins earlier calls *returned* in this
    session (`lib/coin-book.ts`: `mintShieldedToken`'s coin,
    `sendShielded`'s `sent`/`change`). Each entry says where it came from
    ("mintAndSendShielded → sent"), because the book can't tell who holds a
    coin. A coin is dropped once a call takes it. The list is in memory only.
    A purpose-built form that returns coins should call `recordCoins` so they
    show up. `QualifiedShieldedCoinInfo` (a coin plus its Merkle-tree index)
    has no form.
  - **Return values are shown** under the form (`formatResult` in
    `lib/ledger-format.ts`; nothing for `[]`). For that, `onSubmit` resolves
    to a `CircuitOutcome`: `{ ok: true, result }` or `{ ok: false }`. The
    generated panel gets `ok` from `deployment.run(...)`, which resolves to
    true on success and false on failure (the error is in `error`), and the
    result from the wrapper's `.private.result`. If `onSubmit` returns
    nothing, the form just submits.
  - **`<WalletBalancesCard>`** (`components/wallet-balances-card.tsx`,
    `hooks/use-wallet-balances.ts`, `lib/tokens.ts`) polls the connected
    wallet's unshielded and shielded balances. NIGHT is labelled and shown in
    STAR. Pass `labels` for the contract's own token colors (hex; compute them
    with `rawTokenType(domainSep, address)`), and `refreshKey={busy}` to
    re-poll when a call starts and ends. It shows the wallet's side only:
    the indexer reports a contract's balance as of its deploy.
  - **No form, a TODO line instead:** a circuit with any other argument type
    (other structs, tuples, vectors, ...). Also a circuit with a Bytes
    argument named like a secret
    (`secret`, `sk`, `priv`, `seed`) or a one-time value (`nonce`, `salt`). A
    form would ask the user to paste or invent it. Generate it in code
    instead. Generate a secret once, keep it in private state and pass it
    from there, as private-party does with `_secret`. Generate a one-time
    value fresh for every call: a shielded coin follows from its mint nonce,
    so reusing a nonce mints the same coin again (token-transfers'
    `randomNonce`).

  The forms already submit and work as-is. Replace them with purpose-built UI
  where the example deserves it, as hello-world and calculator do. Run each
  call in `deployment.run("<label>", …)` so busy and error state are shared.
- **`src/__tests__/<name>-circuits.test.ts`:** constructs the real contract in
  memory and decodes its ledger, with one `it.todo` per circuit. Replace each
  todo with a real `impureCircuits.<c>` call (see `message.test.ts` in
  hello-world, or calculator's, which replays the Node test's sequence). It
  also holds type-level checks, run by `typecheck`, that each wrapper hits the
  submitting `callTx` overload and takes exactly the circuit's arguments. Keep
  them when you edit the wrappers. When the contract checks its unshielded
  balance (`unshieldedBalance*`), the TODO block also shows
  `withUnshieldedBalance` (template-owned `__tests__/contract-balance.ts`). An
  in-memory context starts with an empty contract balance, so without it such
  an assert always fails. Plain sends and receives don't check it, and they run
  in memory without it. When the contract moves tokens, the TODO block points
  at the call's `Effects` (see Gotchas).
- **Input validation:** a circuit's own checks (Uint range casts, asserts,
  a throwing witness) reject bad input while midnight-js runs the circuit
  locally, before proving or any wallet prompt. The raw message is a
  `CompactError` such as "cast from Field or Uint value to smaller Uint value
  failed". If you pre-check inputs in the panel for a readable reason, test the
  pre-check against the real circuits so the two can't drift (calculator's
  `evaluate()` is checked this way on an edge-value grid).
- **`README.md`:** what the UI adds, and a "TODO: end-to-end verification
  with a wallet" checklist until those steps pass.
<!-- @if monorepo -->
- **`verification.json`:** the status of the steps CI can't run (see the
  Verification checklist).
<!-- @endif -->

When deploying needs constructor args, or the private-state factory takes
arguments, the generator cannot invent values:
- `deploy<Name>` / `join<Name>` take them as parameters.
- The panel's deploy and join reject with a `TODO` error until you supply them.
- The circuits test's construction case is `it.todo`. Its comment names the
  constructor's and the factory's parameters.

Take the values from the example's Node test. To collect deploy input from
the user, type the hook as `useDeployment<Contract, Input>({ deploy, join })`,
where `deploy(providers, input)` receives it. Pass the form as
`<DeploymentCard deployment={…} deployForm={<YourForm/>} />`: it replaces the
plain Deploy button and calls `deployment.deploy(input)`. `join` never takes
user input, because it also runs unattended when a reload re-joins. See
battleship's `ShipForm`.

### 4. Pins (already set by the template; keep them)

- **Exact versions:** `midnight-js-*` `6.0.0`,
  `@midnightntwrk/wallet-sdk-address-format` `4.0.1` and
  `@midnightntwrk/dapp-connector-api` `4.1.0`.
- **`@swc/core` `1.15.47` under `vite-plugin-top-level-await`** (an override
  in `toolchain.json`): the plugin's 1.6.0, the latest, fails the production
  build with ``missing field `type` `` on `@swc/core` 1.16. npm 11.2.0 through
  11.17.x skips this override when it installs ui/ (`npm ls @swc/core` then
  shows 1.16). Upgrade npm, then delete `package-lock.json` and every
  `node_modules`, and run `npm install`.
- **No separate runtime packages:** no direct `ledger-v9`, `compact-runtime` or
  `compact-js`. Import them via
  `@midnightntwrk/midnight-js-protocol/{ledger,compact-runtime,compact-js}`.
<!-- @if monorepo -->
- **Vite:** `"vite": "6.4.5"`, matching the hoisted root Vite (see root
  `AGENTS.md`).
- **Scripts:** only `copy:zk`, `dev`, `build`, `preview`, `typecheck` and
  `test:unit`. **Never** add `compile`, `test`, `test:local`, `env:up` or
  `wait:dust`: root aggregates would pull the UI into CI's local-network runs.
  `copy:zk` is chained explicitly, not a `pre*` hook, so the order shows in the script.

After `npm install`, check the hoisting didn't move:

```bash
node -p "require('./node_modules/vite/package.json').version"   # 6.4.5
node -p "require('./node_modules/bn.js/package.json').version"  # 5.2.5
```

<!-- @endif -->
<!-- @if standalone -->
- **Vite:** `"vite": "6.4.5"`. npm hoists it to the project root, where the
  contract tests' vitest config loads it too.
- **Scripts:** only `copy:zk`, `dev`, `build`, `preview`, `typecheck` and
  `test:unit`. Don't add `compile`, `test`, `test:local`, `env:up` or
  `wait:dust`: `npm run <script> --workspaces` would pull the UI into them.

After `npm install`, check the hoisting didn't move:

```bash
node -p "require('./node_modules/vite/package.json').version"   # 6.4.5
```

<!-- @endif -->
Don't scaffold with `/midnight-dapp-dev:init` or by copying another UI.
The generator produces the same result deterministically and keeps it
drift-checked.

### 5. Contracts with private state or witnesses

<!-- @if monorepo -->
The generator wires witnesses and the private-state factory.
`examples/calculator/ui` runs a stateless witness. `examples/battleship/ui`
runs witnesses that read and update per-player private state (a secret key
and ship cells).

<!-- @endif -->
<!-- @if standalone -->
The generator wires witnesses and the private-state factory, from
`contract/witnesses.ts`.

<!-- @endif -->
- **Choose the store** with `--private-state` (§1). Losing private state
  locks the user out when it holds a secret key that is their on-chain
  identity, a commitment's opening, or anything the contract later checks
  against a commitment. Use `persistent` for those. `memory` is fine when
  the state is throwaway or re-derivable.
- **`persistent`** (`midnight/private-state.ts`) is midnight-js's own
  `levelPrivateStateProvider`. In the browser, `level` resolves to
  `browser-level` (IndexedDB). It is AES-GCM encrypted with the `webcrypto`
  backend, and scoped by the wallet's shielded coin public key, so each wallet
  account has its own store. The template adds:
  - a `PassphraseCard` that App shows instead of the panel until unlocked.
    The passphrase is held in React state only; never put it in storage.
  - a **canary** entry. The provider never checks the password until it
    decrypts something, so without the canary a wrong passphrase would
    surface later as an opaque AES-GCM failure in the middle of a tx.
  - the passphrase policy (`validatePassword`: 16+ chars, 3 character
    classes, no runs or sequences), checked in the card before unlocking.
  - **no recovery**: clearing site data or forgetting the passphrase loses
    the state (the provider's own warning). Say so in the UI.
  - a lazy `import()`. With `memory`, `PRIVATE_STATE_STORAGE` is a constant,
    so Rollup drops the import and `level` isn't bundled at all.
- **Rejoining must not clobber private state.** `findDeployedContract`
  *overwrites* whatever is stored under `privateStateId` whenever it is
  passed `initialPrivateState` (`setOrGetInitialPrivateState` in
  `midnight-js-contracts`). With a persistent store, that replaces the
  player's secret key on every reload. The generated `join<Name>` checks
  `privateStateProvider.get(PRIVATE_STATE_ID)` first and omits
  `initialPrivateState` when a state exists. Keep that if you rewrite it.
- **A failed automatic re-join keeps the address.** `useDeployment` no longer
  forgets the remembered address when a re-join fails: the indexer may just
  be down, and the address may be the user's only way back to their game.
  The card shows Retry and Forget.
- **Witness updates are stored after each finalized call** (midnight-js sets
  `nextPrivateState`). So a witness that records user input, like
  battleship's `localSetBoard` storing player 2's ships during `acceptGame`,
  persists without any UI code. The deploy is different: it stores the
  `initialPrivateState` you passed, not the constructor's output.
- **Joining gets a fresh private state** when the browser has none for that
  address. A second browser that joins has its own state, not the
  deployer's.
- **Pure circuits** (`pureCircuits`, re-exported from `contract.ts`) run
  locally. Use them to derive what the ledger stores from private state, e.g.
  battleship's `roleOf` compares `getDappPubKey(sk)` with `player1`/`player2`.
- **Multiple contracts** (e.g. `shielded-chips/ui`, generated with
  `--contract roulette`): the generator renders the primary contract only.
  - `copy:zk` serves **every** compiled contract at `/managed/<contract>/`.
  - For each other contract, a seed file builds its `CompiledContract`
    (import `contract/managed/<c>/contract/index.js` and its witnesses, then
    `withCompiledFileAssets("managed/<c>")`) and gets its providers from
    `useMidnightProviders().providersFor<Circuits>("managed/<c>")`. That
    bundle shares the wallet, proving settings and passphrase, but has its
    own `FetchZkConfigProvider`, proof provider and private-state store.
  - Don't reuse one bundle's `privateStateProvider` for another contract: its
    contract address is one mutable field. midnight-js sets it when a call
    starts and writes `nextPrivateState` when the call finalizes, so a shared
    store can file one contract's state under the other's address.
  - `useDeployment` remembers one address per network (the primary's). Keep
    the others' addresses in seed code.

### 6. Funding on the local devnet

A new wallet has 0 DUST, and the first tx fails at balancing with
`Wallet.InsufficientFunds: could not balance dust`. A browser wallet may have
no "register for DUST" button (Lace, for one, has none), and the local devnet
has no faucet.

<!-- @if monorepo -->
The root script `npm run fund:wallet <mn_dust_…> [mn_addr_…]` solves this
without any wallet action. Run it from the repo root (inside a workspace, npm
finds only that workspace's scripts); it works for any generated UI. The source is `packages/fast-sync/scripts/fund-wallet.ts`, with
`transferNight` / `registerNightForDust` in `packages/fast-sync/src/local-funding.ts`.
1. Genesis (Alice) sends NIGHT to a throwaway sponsor wallet. There is one
   sponsor per browser wallet, derived from its DUST address.
2. The sponsor registers that NIGHT for DUST generation with the browser
   wallet's DUST address as `dustReceiverAddress`.
3. With the optional unshielded `mn_addr_…`, Alice also sends that wallet
   1,000 NIGHT. A contract that charges the user NIGHT (private-party's
   `checkIn`) needs it.

It is safe to rerun: if that wallet already has a sponsor, the script skips
steps 1–2. While the wallet has no DUST, `<DeploymentCard>` prints the command
with both of its addresses filled in.

Why one sponsor per wallet: a NIGHT key's DUST registration names one
receiver, and NIGHT sent to an already-registered key arrives registered to
that same receiver. The old single shared sponsor could only ever fund the
first wallet on a devnet, and it hung on every later run. Amounts on chain are in STAR (1 NIGHT =
1,000,000 STAR).

Never point it at Alice's own NIGHT: re-registering would redirect the test
suites' DUST. Don't copy it into an example; extend the shared one.

<!-- @endif -->
<!-- @if standalone -->
`npm run fund:wallet <mn_dust_…> [mn_addr_…]`, run from the project root (not
`ui/`), solves this without any wallet action. It is the project's
`scripts/fund-wallet.ts`, which calls
`fundWallet` from `@midnightntwrk/mnkit-wallet`:
1. Genesis (Alice) sends NIGHT to a throwaway sponsor wallet. There is one
   sponsor per browser wallet, derived from its DUST address.
2. The sponsor registers that NIGHT for DUST generation with the browser
   wallet's DUST address as `dustReceiverAddress`.
3. With the optional unshielded `mn_addr_…`, Alice also sends that wallet
   1,000 NIGHT, for a contract that charges the user NIGHT.

It is safe to rerun: if that wallet already has a sponsor, it skips steps
1–2. While the wallet has no DUST, `<DeploymentCard>` prints the command with
both of its addresses filled in.

Why one sponsor per wallet: a NIGHT key's DUST registration names one
receiver, and NIGHT sent to an already-registered key arrives registered to
that same receiver. Amounts on chain are in STAR (1 NIGHT = 1,000,000 STAR).

<!-- @endif -->
## Gotchas (all hit while building these UIs)

- **`isomorphic-ws`:** `indexerPublicDataProvider`'s default WebSocket is
  `undefined` once bundled for the browser (named import from a default-only
  module). Pass `window.WebSocket`. The Vite build warning about it remains
  and is harmless.
- **`optimizeDeps.exclude`:** it must be exactly `@midnightntwrk/ledger-v9`,
  `@midnightntwrk/onchain-runtime-v4` and `midnight-js-protocol`.
  - Excluding `midnight-js-protocol` is required because esbuild can't
    enumerate `export *` from an excluded package.
  - Excluding `compact-runtime` breaks its CommonJS `object-inspect` import.
- **Polyfills:** `nodePolyfills` needs `globals: { Buffer: true, process: true }`.
- **Multiple wallets:** `window.midnight` can hold several wallets, and a
  wallet may also alias itself under a second key pointing at the same object
  (Lace adds `mnLace`). Enumerate and dedupe by object identity. Default to
  the user's remembered choice, else the first wallet found, and prefer no
  wallet vendor. When more than one is installed, always show the picker: the
  first entry isn't necessarily the wallet the user meant (it picked the wrong
  one on a real machine).
- **Network id:** `connect(networkId)` must match the network the wallet is set
  to. Let the user pick it before connecting; everything else comes from
  `getConfiguration()`. The picker offers `undeployed`, `preview` and
<!-- @if monorepo -->
  `preprod`; `mainnet` is opt-in per UI with `"networks": ["mainnet"]` in
  `ui/new-ui.json`, then `npm run new:ui -- <name> --sync`. Opt in only for a UI
  that has been run on mainnet: every deploy and call there spends real DUST.
<!-- @endif -->
<!-- @if standalone -->
  `preprod`; `mainnet` is opt-in per UI with `"networks": ["mainnet"]` in
  `ui/new-ui.json`, then `npx mnkit upgrade`. Opt in only for a UI that has
  been run on mainnet: every deploy and call there spends real DUST.
<!-- @endif -->
- **`Failed to fetch` before proving:** the UI calls the indexer that the
  wallet's `getConfiguration()` reports, so a stale indexer setting in the
  wallet breaks deploys and calls. The old hosted indexers
  (`indexer.mainnet.midnight.network`, `indexer.preprod.midnight.network`)
  return 410 Gone. Fix the endpoint in the wallet's network settings (Lace
  ships Blockfrost for mainnet and preprod), not in the UI.
- **Error shapes:** connector errors are plain objects
  (`type === "DAppConnectorAPIError"`; use no `instanceof`). Wallet fee
  failures are Effect `FiberFailure`s with an empty `message`; the reason is in
  `cause.failure`. Use `lib/errors.ts`.
- **ZK asset 404s:** a missing ZK asset returns Vite's SPA fallback
  (`text/html`), not a 404. Check the content-type when debugging.
- **Node version:** use Node 22 or newer. A shell defaulting to Node 20
  crashed the dev server in hello-world/ui.
- **`Parameters<>` on `callTx`:** each `contract.callTx.<c>` is overloaded as
  `(...args)` and `(txCtx, ...args)`. `Parameters<typeof callTx.c>` picks the
  last overload, so a wrapper typed with it demands a `TransactionContext`
  first. Derive argument types from `Contract["provableCircuits"][c]` minus the
  context instead (`CircuitArgs` in the generated api file).
- **`findDeployedContract` overwrites private state** when given
  `initialPrivateState`; see §5 "Rejoining".
- **Contract bounds aren't type bounds:** a generic form for `Uint<8>` allows
  0–255, but a contract may assert 1–20 (battleship). The circuit's own check
  still rejects bad input, with the raw assert message. Pre-check in the panel,
  and test the pre-check against the circuits over an edge grid.
- **Secrets as circuit arguments:** when a circuit takes a `Bytes<32>` secret
  (private-party's `_secret`), the generic form offers a hex input for it.
  Replace that form. Keep the secret in private state and pass it from there,
  as the Node test does.
- **compact-runtime 0.21+ is async:** `initialState` and every circuit return
  a Promise, and `createCircuitContext` takes one options object
  (`{ circuitId, contractAddress, coinPublicKeyOrZswapState, contractState,
  privateState }`). The query context and private state sit under
  `context.callContext`. Await every call (`await expect(p).rejects.toThrow()`
  for a rejection); the seed circuits tests show the pattern.
- **Era-tagged contract state:** Midnight.js 5 serves each contract state as
  a `ContractStateRead`, whose `contractState` is serialized and tagged with
  the ledger era that wrote it. Decode it with `contractStateData()` from
  `src/midnight/providers.ts`.
- **In-memory contract balance is empty:** `createCircuitContext` starts
  `block.balance` empty, and a `receiveUnshielded` in one in-memory call
  doesn't credit the next. So an `unshieldedBalanceGte` assert always fails
  in vitest. Wrap the context in `withUnshieldedBalance(ctx, amount)` from
  `__tests__/contract-balance.ts`, with what the chain would hold at that
  point (see private-party's circuits test).
- **Token movements aren't ledger state:** mints, sends and receives don't
  show up in `ledger()`. In memory, read them from
  `context.callContext.currentQueryContext.effects` (`unshieldedMints`,
  `unshieldedInputs`, `unshieldedOutputs`, `claimedUnshieldedSpends`,
  `shieldedMints`, `claimedShieldedReceives`, ...). Those Maps are keyed by
  objects (`{ tag: "unshielded", raw }`, `{ tag: "user", address }`), so
  `get()` with a fresh object never matches; compare entries (see
  token-transfers' circuits test). In the browser, show the wallet's
  balances. The indexer's contract-balance query reports deploy-time
  balances, per the token-transfers Node test.
- **jsdom and `@scure/base`:** the address codec checks `instanceof
  Uint8Array`, which fails across jsdom's realm. Test code that encodes or
  decodes Bech32m under `// @vitest-environment node`.
- **Wide `Uint` bounds:** `contract-info.json` stores `maxval` as a JSON
  number, and `Uint<64>` and wider exceed 2^53. `JSON.parse` silently rounds
  them. The generator reads the exact source text instead; do the same if you
  read the file yourself.

## Verification checklist

<!-- @if monorepo -->
Run the checks in order, and report which ones you actually ran.

1. `npm install` (then `npm ci` passes), and check the
   hoisting as in step 2.
2. `npm run typecheck -w @midnight-ntwrk/example-<name>-ui`: the real
   proof that provider wiring matches the SDK types.
3. `npm run test:unit -w @midnight-ntwrk/example-<name>-ui`, with at least:
   - wallet connect, error and selection tests (mocked `window.midnight`)
   - a test that the proving toggle picks the right factory (mock the two
     proof-provider modules)
   - a `// @vitest-environment node` test that runs the **real compiled
     circuits** in memory (`createConstructorContext`,
     `createCircuitContext`, `contract.impureCircuits.<c>`) and checks your
     ledger observable decodes the resulting states
4. `npm run build -w @midnight-ntwrk/example-<name>-ui`.
5. No regression: the example's `npm run env:up && npm run wait:dust && npm run test:local`
   still passes, and so does one other example's vitest run.
<!-- @endif -->
<!-- @if standalone -->
Run the checks in order, and report which ones you actually ran.

1. `npm install` at the project root, and check the hoisting as in §4.
2. `npm run typecheck --workspace ui`: the real proof that provider wiring
   matches the SDK types.
3. `npm run test:unit --workspace ui`, with at least:
   - wallet connect, error and selection tests (mocked `window.midnight`)
   - a test that the proving toggle picks the right factory (mock the two
     proof-provider modules)
   - a `// @vitest-environment node` test that runs the **real compiled
     circuits** in memory (`createConstructorContext`,
     `createCircuitContext`, `contract.impureCircuits.<c>`) and checks your
     ledger observable decodes the resulting states
4. `npm run build --workspace ui`.
5. No regression: `npm run validate` (local network, DUST, `test:local`)
   still passes.
<!-- @endif -->
<!-- @if monorepo -->
6. In the browser (`npm run dev`), before involving the wallet:
<!-- @endif -->
<!-- @if standalone -->
6. In the browser (`npm run dev --workspace ui`), before involving the wallet:
<!-- @endif -->
   - In the page console, run a circuit in memory (this proves WASM loads).
     The runtime isn't pre-bundled, so import it by its `/@id/` path:
     ```js
     const rt = await import('/@id/@midnightntwrk/midnight-js-protocol/v9/compact-runtime');
     const m = await import('/src/midnight/contract.ts');
     const c = new m.Contract({});  // or the witnesses, via '/@fs/<abs path>/contract/witnesses.ts'
     const pk = '00'.repeat(32);
     const { currentContractState: s } = await c.initialState(rt.createConstructorContext({}, pk));
     const ctx = rt.createCircuitContext({ circuitId: '<circuit>', contractAddress: rt.dummyContractAddress(),
       coinPublicKeyOrZswapState: pk, contractState: s.data, privateState: {} });
     m.ledger((await c.impureCircuits.<circuit>(ctx, ...args)).context.callContext.currentQueryContext.state);
     ```
   - `fetch('/managed/<name>/keys/<circuit>.verifier')` returns binary data,
     not `text/html`. (Vite may send no content-type at all; that's fine.
     Check that the byte length matches the file.)
   - With `persistent` private state: in the console,
     `persistentPrivateStateProvider({ accountId, passphrase })` from
     `/src/midnight/private-state.ts`, `forContract(<address>)`, `set` a
     state, reload, open it again and `get` it back. Then check that a wrong
     passphrase throws `WrongPassphraseError`. Delete the test database
     afterwards (`indexedDB.deleteDatabase("level-js-<name>-ui-private-state")`).
<!-- @if monorepo -->
7. With the wallet (needs a human for the approvals):
   - `npm run env:up`, then `npm run fund:wallet <mn_dust_…> [mn_addr_…]`.
   - Deploy, call each circuit, and watch the ledger update, in both proving
     modes.
   - Join from a second profile.
   - With `persistent` private state: reload mid-use. After the passphrase,
     the page re-joins and the user can still act. A wrong passphrase is
     refused.
   - Then repeat on preprod.
8. Record what you ran. In `ui/verification.json`, set each step you ran to
   `verified` (or `partial`), with a `date` and `notes` saying exactly what
   ran. Then run `npm run new:ui -- <name> --sync`, which regenerates the table in
   `packages/mnkit/templates/ui/VERIFIED.md`. Name the wallet you used in each wallet
   step's `notes`. Once the wallet checklist in `ui/README.md` passes, delete
   it: `--check` refuses a `walletCalls: verified` while it's still there.
<!-- @endif -->
<!-- @if standalone -->
7. With the wallet (needs a human for the approvals):
   - `npm run env:up`, then `npm run fund:wallet <mn_dust_…> [mn_addr_…]`.
   - Deploy, call each circuit, and watch the ledger update, in both proving
     modes.
   - Join from a second profile.
   - With `persistent` private state: reload mid-use. After the passphrase,
     the page re-joins and the user can still act. A wrong passphrase is
     refused.
   - Then repeat on preprod.
<!-- @endif -->
