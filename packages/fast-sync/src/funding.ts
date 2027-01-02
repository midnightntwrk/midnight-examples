// The faucet funding gate for remote (preview/preprod) runs.
//
// "Synced" is not "funded". syncWallet's isStrictlyComplete() means the wallet
// has caught up to chain tip; a wallet that has never been funded is at tip
// with zero coins and fails its first submit with Wallet.InsufficientFunds.
//
// This blocks instead: it prints the address, waits for NIGHT to land from the
// faucet, registers that NIGHT for DUST generation, then waits again for
// spendable DUST to accrue (the registration self-funds from the DUST its own
// NIGHT generates, so that second wait is real).
//
// Lifted from examples/hello-world's test suite, which was the only place in
// the repo that did this, and generalized with `registerDust` for Dave.

import type { EnvironmentConfiguration } from '@midnightntwrk/testkit-js';
import { unshieldedToken } from '@midnightntwrk/midnight-js-protocol/v9';
import type { FacadeState, UnshieldedKeystore, WalletFacade } from '@midnightntwrk/wallet-sdk';
import * as Rx from 'rxjs';
import type { Logger } from 'pino';

/** How long to wait for a human to visit the faucet, and for DUST to accrue. */
export const FUND_TIMEOUT_MS = Number(process.env['MIDNIGHT_FUND_TIMEOUT_MS'] ?? 30 * 60_000);

/** Whether the wallet holds NIGHT. Other unshielded tokens don't count: only NIGHT generates DUST. */
function hasNight(s: FacadeState): boolean {
  return (s.unshielded.balances[unshieldedToken().raw] ?? 0n) > 0n;
}

/** How long one indexer request may take before it counts as unanswered. */
const INDEXER_REQUEST_TIMEOUT_MS = 10_000;

/**
 * The indexer's latest block timestamp, or undefined while it can't be read.
 * Bounded by `timeoutMs`: a stalled indexer would otherwise hold the request
 * for undici's 300-second default, well past the caller's deadline.
 */
async function latestBlockTime(indexerHttpUrl: string, timeoutMs: number): Promise<Date | undefined> {
  try {
    const res = await fetch(indexerHttpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ block { timestamp } }' }),
      signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    });
    const body = (await res.json()) as { data?: { block?: { timestamp?: number } } };
    const ts = body.data?.block?.timestamp;
    return typeof ts === 'number' ? new Date(ts) : undefined;
  } catch {
    return undefined;
  }
}

/** 1 DUST is 10^15 Specks (SPECKS_PER_DUST in the ledger). */
const SPECKS_PER_DUST = 10n ** 15n;

/**
 * The DUST a wallet must hold before a suite transacts: enough to pay for a
 * deploy. MIDNIGHT_MIN_DUST overrides it, in DUST (default 60).
 */
const MIN_DUST_SPECKS =
  BigInt(Math.round(Number(process.env['MIDNIGHT_MIN_DUST'] ?? '60') * 1e6)) * (SPECKS_PER_DUST / 10n ** 6n);

function formatDust(specks: bigint): string {
  return `${specks / SPECKS_PER_DUST}.${(specks % SPECKS_PER_DUST).toString().padStart(15, '0').slice(0, 6)}`;
}

/**
 * Block until the wallet holds at least `minCoins` spendable DUST coin(s).
 *
 * With `indexerHttpUrl`, also block until the DUST is worth at least
 * MIN_DUST_SPECKS (MIDNIGHT_MIN_DUST, default 60 DUST) at the latest block's
 * time, which is the time the wallet values DUST at when it balances a
 * transaction. DUST accrues after registration, so a freshly registered wallet
 * holds a coin worth almost nothing, too little to pay for a deploy ("could not
 * balance dust"). On a fresh local devnet the DUST coins exist from genesis,
 * but until the first block after genesis the latest block carries the genesis
 * timestamp, when they are worth 0.
 *
 * Shared by the funding gate and each project's scripts/wait-for-dust.ts.
 */
export async function waitForDust(
  logger: Logger,
  wallet: WalletFacade,
  minCoins = 1,
  timeoutMs = 180_000,
  indexerHttpUrl?: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  logger.info(`Waiting for >=${minCoins} spendable DUST coin(s) (timeout ${timeoutMs}ms)...`);
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.tap((s: FacadeState) =>
        logger.info(`dust: ${s.dust.availableCoins.length} coin(s), ${formatDust(s.dust.balance(new Date()))} DUST`),
      ),
      Rx.filter((s: FacadeState) => s.dust.availableCoins.length >= minCoins),
      Rx.take(1),
      Rx.timeout({
        each: timeoutMs,
        with: () => Rx.throwError(() => new Error(`No spendable DUST coin within ${timeoutMs}ms`)),
      }),
    ),
  );
  if (indexerHttpUrl) {
    logger.info(`Waiting for >=${formatDust(MIN_DUST_SPECKS)} DUST at the latest block...`);
    let latest = state;
    let lastLogged = 0;
    for (;;) {
      const blockTime = await latestBlockTime(indexerHttpUrl, Math.min(INDEXER_REQUEST_TIMEOUT_MS, deadline - Date.now()));
      const atBlock = blockTime ? latest.dust.balance(blockTime) : 0n;
      if (atBlock >= MIN_DUST_SPECKS) {
        logger.info(`dust: ${formatDust(atBlock)} DUST at the latest block (${blockTime?.toISOString()})`);
        break;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `DUST at ${formatDust(atBlock)}, below ${formatDust(MIN_DUST_SPECKS)}, after ${timeoutMs}ms ` +
            `(block time ${blockTime?.toISOString() ?? 'unknown'})`,
        );
      }
      if (Date.now() - lastLogged >= 60_000) {
        logger.info(`  DUST ${formatDust(atBlock)} / ${formatDust(MIN_DUST_SPECKS)}`);
        lastLogged = Date.now();
      }
      await new Promise((r) => setTimeout(r, 5_000));
      latest = await Rx.firstValueFrom(wallet.state());
    }
  }
  logger.info('DUST ready.');
}

export interface FundingGateOptions {
  /**
   * Register the wallet's NIGHT for DUST generation and wait for DUST.
   *
   * Pass false for Dave: the sponsorship suite needs a wallet that holds
   * tNIGHT but deliberately has NO DUST, because the whole point is that
   * Alice pays his fees. Registering him would break the suite's premise.
   */
  registerDust?: boolean;
  /** Label used in the log line, e.g. the role name. */
  label?: string;
}

/**
 * Hold until the wallet is usable on a remote network.
 *
 * Returns immediately once the wallet already has what it needs, so this is
 * cheap on every run after the first — the funding prompt only appears when
 * the wallet genuinely has no NIGHT.
 *
 * The DUST wait reads `envConfig.indexer` for the latest block's time, so the
 * DUST is spendable at block time, not just present (see waitForDust).
 */
export async function waitForNightThenDust(
  logger: Logger,
  wallet: WalletFacade,
  keystore: UnshieldedKeystore,
  envConfig: EnvironmentConfiguration,
  faucet: string,
  opts: FundingGateOptions = {},
): Promise<void> {
  const { registerDust = true, label = 'wallet' } = opts;
  const address = String(keystore.getBech32Address());

  // Peek at the current state to decide whether to prompt at all. Bounded:
  // if state() has not emitted yet we simply assume "not funded" and fall into
  // the wait below, which has its own timeout. An unbounded firstValueFrom here
  // would hang the whole beforeAll hook instead.
  const current = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.timeout({ each: 30_000, with: () => Rx.of(null) }),
      Rx.catchError(() => Rx.of(null)),
    ),
  );
  if (current === null || !hasNight(current)) {
    logger.info('────────────────────────────────────────────────────────────');
    logger.info(`Fund ${label} with NIGHT at the faucet — the suite resumes automatically once it arrives:`);
    logger.info(`  address: ${address}`);
    logger.info(`  faucet:  ${faucet}`);
    if (!registerDust) {
      logger.info('  NOTE: this wallet must NOT have DUST delegated — send tNIGHT only.');
    }
    logger.info('────────────────────────────────────────────────────────────');

    await Rx.firstValueFrom(
      wallet.state().pipe(
        Rx.filter(hasNight),
        Rx.take(1),
        Rx.timeout({
          each: FUND_TIMEOUT_MS,
          with: () =>
            Rx.throwError(
              () => new Error(`No NIGHT at ${address} within ${FUND_TIMEOUT_MS}ms — fund it at ${faucet}`),
            ),
        }),
      ),
    );
  }

  if (!registerDust) {
    logger.info(`${label}: NIGHT present; skipping DUST registration by design.`);
    return;
  }

  logger.info(`${label}: NIGHT present; registering NIGHT->DUST generation...`);
  await registerNightForDust(logger, wallet, keystore);
  await waitForDust(logger, wallet, 1, FUND_TIMEOUT_MS, envConfig.indexer);
  logger.info(`${label}: funded and ready.`);
}

// Register every not-yet-registered NIGHT UTXO for DUST generation, unless the
// wallet already holds DUST. This is what testkit's waitForFunds does, minus
// its strict syncWallet check (90 s, not configurable). That check needs the
// unshielded wallet's applied id to equal the indexer's latest
// UnshieldedTransactionsProgress.highestTransactionId. A new transaction moves
// the applied id at once, but the highest id only moves on the indexer's next
// progress poll. Current indexers (Blockfrost's among them) back that poll off
// to ~4 min on an idle subscription, so right after the faucet transfer the
// check times out even though the NIGHT is spendable. waitForDust below is the
// real readiness gate.

/** How often, and how long to wait, when retrying DUST registration after a protocol-version mismatch. */
const DUST_REGISTRATION_RETRY_ATTEMPTS = 10;
const DUST_REGISTRATION_RETRY_DELAY_MS = 2_000;

const PROTOCOL_VERSION_MISMATCH_TAG =
  '@midnightntwrk/wallet-sdk-abstractions/WalletTransaction/ProtocolVersionMismatchError';

function isProtocolVersionMismatchError(err: unknown): boolean {
  // The SDK's error carries `_tag` set to exactly this string (checked on
  // wallet-sdk-abstractions 3.0.0); the `name`/class-name checks add nothing.
  return (
    err != null &&
    typeof err === 'object' &&
    (err as { _tag?: unknown })._tag === PROTOCOL_VERSION_MISMATCH_TAG
  );
}

/**
 * Wallet SDK 2.0.0 can throw ProtocolVersionMismatchError on a
 * `registerNightUtxosForDustGeneration` call made while the facade is still
 * crossing a protocol boundary (midnight-examples#93).
 * `registerNightForDust` waits for the facade to settle before registering,
 * but a crossing can still land between that read and this call — so retry
 * over a few blocks as a backstop. Same approach as the examples'
 * src/wallet.ts copies, for standalone projects that take
 * `waitForNightThenDust` from this package.
 */
async function registerNightUtxosForDustGenerationRetrying<T>(
  logger: Logger,
  register: () => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= DUST_REGISTRATION_RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await register();
    } catch (err) {
      lastError = err;
      if (!isProtocolVersionMismatchError(err) || attempt === DUST_REGISTRATION_RETRY_ATTEMPTS) {
        throw err;
      }
      logger.warn(
        `DUST registration hit ProtocolVersionMismatchError (attempt ${attempt}/${DUST_REGISTRATION_RETRY_ATTEMPTS}); retrying in ${DUST_REGISTRATION_RETRY_DELAY_MS}ms`,
      );
      await new Promise((resolve) => {
        setTimeout(resolve, DUST_REGISTRATION_RETRY_DELAY_MS);
      });
    }
  }
  throw lastError;
}

async function registerNightForDust(
  logger: Logger,
  wallet: WalletFacade,
  keystore: UnshieldedKeystore,
): Promise<void> {
  // Registration needs the facade settled on one side of a protocol
  // boundary: the first state emission can land mid-crossing, while the
  // facade is still bound to the version the laggard wallets are on, and
  // registration then fails with ProtocolVersionMismatchError
  // (midnight-examples#93). testkit's syncWallet waits for the same
  // `protocol._tag === 'Settled'` reading; the retry below stays as a
  // backstop for a crossing that lands between this read and the call.
  // Bounded overall (`first`, not `each`): the state keeps emitting while the
  // wallets cross, so a per-emission timeout would never fire on a stall.
  let lastProtocol: FacadeState['protocol'] | undefined;
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.tap((s: FacadeState) => {
        lastProtocol = s.protocol;
      }),
      Rx.filter((s: FacadeState) => s.protocol._tag === 'Settled'),
      Rx.timeout({
        first: FUND_TIMEOUT_MS,
        with: () =>
          Rx.throwError(() => {
            const p = lastProtocol;
            const behind = p?._tag === 'Crossing' ? ` (${p.behind.join(', ')} behind)` : '';
            return new Error(
              `wallets still crossing a protocol boundary after ${FUND_TIMEOUT_MS}ms${behind}`,
            );
          }),
      }),
    ),
  );
  if (state.dust.balance(new Date()) > 0n) {
    logger.info('Wallet already holds DUST; skipping registration.');
    return;
  }
  const night = unshieldedToken().raw;
  const unregistered = state.unshielded.availableCoins.filter(
    (coin) => coin.utxo.type === night && !coin.meta.registeredForDustGeneration,
  );
  if (unregistered.length === 0) {
    // Already registered (e.g. by an earlier run that died before DUST
    // accrued); waitForDust picks it up from here.
    logger.info('No unregistered NIGHT UTXOs; waiting for DUST from the existing registration.');
    return;
  }
  logger.info(`Registering ${unregistered.length} NIGHT UTXO(s) for DUST generation...`);
  const recipe = await registerNightUtxosForDustGenerationRetrying(logger, () =>
    wallet.registerNightUtxosForDustGeneration(
      unregistered,
      keystore.getPublicKey(),
      (payload) => keystore.signDataAsync(payload),
    ),
  );
  const txId = await wallet.submitTransaction(await wallet.finalizeRecipe(recipe));
  logger.info(`DUST registration tx submitted: ${txId}`);
}
