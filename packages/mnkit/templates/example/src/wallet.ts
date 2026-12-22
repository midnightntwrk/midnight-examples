// This file is part of example-__name__.
// Copyright (C) Midnight Foundation
// SPDX-License-Identifier: Apache-2.0
// Licensed under the Apache License, Version 2.0 (the "License");
// You may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type CoinPublicKey,
  type EncPublicKey,
  type FinalizedTransaction,
  type PreBinding,
  type Proof,
  type SignatureEnabled,
  Transaction,
  LedgerParameters,
  unshieldedToken,
  ZswapSecretKeys,
} from '@midnightntwrk/midnight-js-protocol/v9';
import {
  LedgerTransaction,
  type Ledger9WalletProvider,
  type TransactionAnswer,
} from '@midnightntwrk/midnight-js-types';
import { ttlOneHour } from '@midnightntwrk/midnight-js-utils';
import {
  createKeystore,
  DefaultForkSchedule,
  ProtocolVersion,
  WalletTransaction,
  DustWallet,
  InMemoryTransactionHistoryStorage,
  mergeWalletEntries,
  ShieldedWallet,
  UnshieldedWallet,
  WalletEntrySchema,
  WalletFacade,
  type FacadeState,
  type UnshieldedKeystore,
  type WalletSeeds,
  ShieldedAddress,
  ShieldedCoinPublicKey,
  ShieldedEncryptionPublicKey,
} from '@midnightntwrk/wallet-sdk';
import {
  type DustWalletOptions,
  type EnvironmentConfiguration,
  FluentWalletBuilder,
  logger as testkitLogger,
} from '@midnightntwrk/testkit-js';
import * as Rx from 'rxjs';
import type { Logger } from 'pino';

// A proven, not yet bound ledger 9 transaction: what a contract call or deploy
// hands the wallet to balance.
type UnboundTransaction = Transaction<SignatureEnabled, Proof, PreBinding>;

/**
 * Midnight.js 5 passes transactions as era-tagged byte handles. Decode a proven
 * one into the ledger 9 transaction the wallet SDK balances.
 */
export function unboundFromHandle(handle: LedgerTransaction<'Unbound'>): UnboundTransaction {
  if (handle.era !== 'v9') throw new Error(`expected a ledger 9 transaction, got ${handle.era}`);
  return Transaction.deserialize('signature', 'proof', 'pre-binding', handle.serialize());
}

/** The secret a wallet is built from: a hex seed or a BIP-39 mnemonic. */
export type WalletSecret = { kind: 'seed'; value: string } | { kind: 'mnemonic'; value: string };

// testkit logs through its own module-level logger. At info it prints the
// wallet's indexer and relay URLs, which carry the API keys on preprod, and
// two lines per sync update. Keep only its warnings and errors.
testkitLogger.level = 'warn';

export class MidnightWalletProvider implements Ledger9WalletProvider {
  readonly wallet: WalletFacade;
  readonly unshieldedKeystore: UnshieldedKeystore;

  private readonly zswapSecretKeys: ZswapSecretKeys;

  private constructor(
    private readonly logger: Logger,
    wallet: WalletFacade,
    private readonly seeds: WalletSeeds,
    unshieldedKeystore: UnshieldedKeystore,
  ) {
    this.wallet = wallet;
    this.unshieldedKeystore = unshieldedKeystore;
    this.zswapSecretKeys = ZswapSecretKeys.fromSeed(seeds.shielded);
  }

  getCoinPublicKey(): CoinPublicKey {
    return this.zswapSecretKeys.coinPublicKey;
  }

  getEncryptionPublicKey(): EncPublicKey {
    return this.zswapSecretKeys.encryptionPublicKey;
  }

  // Wallet SDK 2 balances and submits handles adopted at the chain's current
  // protocol version, and hands back a handle to unwrap. The keys come from the
  // seeds the wallet was started with, so balancing no longer takes them.
  async balanceTx(
    handle: LedgerTransaction<'Unbound'>,
    ttl: Date = ttlOneHour(),
  ): Promise<TransactionAnswer> {
    const tx = unboundFromHandle(handle);
    const active = await this.activeProtocolVersion();
    const recipe = await this.wallet.balanceUnboundTransaction(
      WalletTransaction.adopt('Unbound', tx, active),
      { ttl },
    );
    // Balancing may add unshielded inputs (e.g. NIGHT spent to fund a
    // contract's receiveUnshielded). Those inputs need signatures from the
    // unshielded keystore; without this step the node rejects the transaction
    // with InputsSignaturesLengthMismatch (Custom error 192).
    const signed = await this.wallet.signRecipe(recipe, (payload) =>
      this.unshieldedKeystore.signDataAsync(payload),
    );
    const finalized = await this.wallet.finalizeRecipe(signed);
    const accepted = ProtocolVersion.epochOf(active, DefaultForkSchedule.v9);
    const unwrapped = WalletTransaction.unwrapWithin<FinalizedTransaction>(finalized, accepted);
    if (unwrapped._tag === 'Left') throw unwrapped.left;
    return unwrapped.right;
  }

  async submitTx(tx: LedgerTransaction<'Finalized', 'v9'> | FinalizedTransaction): Promise<string> {
    const finalized: FinalizedTransaction = LedgerTransaction.isLedgerTransaction(tx)
      ? Transaction.deserialize('signature', 'proof', 'binding', tx.serialize())
      : tx;
    const active = await this.activeProtocolVersion();
    return this.wallet.submitTransaction(WalletTransaction.adopt('Finalized', finalized, active));
  }

  private async activeProtocolVersion(): Promise<ProtocolVersion.ProtocolVersion> {
    return (await Rx.firstValueFrom(this.wallet.state())).activeProtocolVersion;
  }

  /** This wallet's own shielded address, for self-transfers. */
  getShieldedAddress(): ShieldedAddress {
    return new ShieldedAddress(
      ShieldedCoinPublicKey.fromHexString(this.getCoinPublicKey()),
      ShieldedEncryptionPublicKey.fromHexString(this.getEncryptionPublicKey()),
    );
  }

  /**
   * Send `amount` of `tokenType` from this wallet back to itself.
   *
   * You don't need this to pay a contract. A coin a circuit `receiveShielded`s
   * is a NEW coin the transaction creates: pass `freshCoin(color, value)` from
   * src/test/coins.ts, and the wallet pays for it from whichever
   * coins it selects and makes change. That pays an exact amount, and since
   * the nonce is fresh, nobody who knows your wallet's coins (whoever minted or
   * sent them) can recognise it. Earlier examples did a self-transfer like
   * this before every deposit to get the same effect.
   *
   * What it is for: reshaping the wallet itself, for example to hold a coin of
   * an exact value for a test.
   */
  async splitShieldedCoin(
    tokenType: string,
    amount: bigint,
    ttl: Date = ttlOneHour(),
  ): Promise<void> {
    const balanceOf = async (): Promise<bigint> => {
      const state = await this.wallet.waitForSyncedState();
      return state.shielded.balances[tokenType] ?? 0n;
    };
    // A self-transfer is value preserving for this token (fees are paid in
    // DUST), so the pre-transfer balance is what we wait to see come back.
    const expected = await balanceOf();

    this.logger.info(`Self-transferring ${amount} of ${tokenType.slice(0, 16)}… to re-nonce`);
    const recipe = await this.wallet.transferTransaction(
      [
        {
          type: 'shielded',
          outputs: [{ type: tokenType, receiverAddress: this.getShieldedAddress(), amount }],
        },
      ],
      { ttl, payFees: true },
    );
    const signed = await this.wallet.signRecipe(recipe, (payload) =>
      this.unshieldedKeystore.signDataAsync(payload),
    );
    const finalized = await this.wallet.finalizeRecipe(signed);
    await this.wallet.submitTransaction(finalized);

    // submitTransaction returns once the transaction is accepted, not once it
    // is on chain and indexed. Until then the input coin is spent and the
    // replacement is not visible yet, so wait for the balance to reappear
    // before anyone tries to use the new coin.
    const deadline = Date.now() + 300_000;
    for (;;) {
      if ((await balanceOf()) === expected) {
        this.logger.info('Re-nonced coin is visible; split complete');
        return;
      }
      if (Date.now() > deadline) {
        throw new Error(`Split of ${tokenType} did not settle within 300s`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }

  async start(): Promise<void> {
    this.logger.info('Starting wallet...');
    await this.wallet.start(this.seeds);
  }

  async stop(): Promise<void> {
    return this.wallet.stop();
  }

  /**
   * Build an un-started wallet provider from a seed or mnemonic. A new wallet's
   * first sync takes seconds on a local devnet and about 6 minutes on preprod,
   * where it skips the Ledger 8 DUST history.
   */
  static async build(
    logger: Logger,
    env: EnvironmentConfiguration,
    secret: WalletSecret,
  ): Promise<MidnightWalletProvider> {
    const dustOptions: DustWalletOptions = {
      ledgerParams: LedgerParameters.initialParameters(),
      additionalFeeOverhead: 1_000n,
      feeBlocksMargin: 5,
    };

    const base = FluentWalletBuilder.forEnvironment(env)
      .withDustOptions(dustOptions);
    const builder =
      secret.kind === 'mnemonic'
        ? base.withMnemonic(secret.value)
        : base.withSeed(secret.value);

    skipLedgerV8DustHistory(builder);

    const { wallet, seeds, keystore } = await restoreOrBuild(logger, env, builder, dustOptions);

    logger.info(
      `Wallet built from ${secret.kind}; address ${String(keystore.getBech32Address())}`,
    );

    return new MidnightWalletProvider(logger, wallet, seeds, keystore);
  }
}

function isProgressStrictlyComplete(progress: unknown): boolean {
  if (!progress || typeof progress !== 'object') {
    return false;
  }
  const candidate = progress as { isStrictlyComplete?: unknown };
  if (typeof candidate.isStrictlyComplete !== 'function') {
    return false;
  }
  return (candidate.isStrictlyComplete as () => boolean)();
}

export async function syncWallet(
  logger: Logger,
  wallet: WalletFacade,
  timeout = 300_000,
): Promise<FacadeState> {
  logger.info('Syncing wallet...');
  let emissionCount = 0;
  const state = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.tap((state: FacadeState) => {
        emissionCount++;
        const shielded = isProgressStrictlyComplete(state.shielded.progress);
        const unshielded = isProgressStrictlyComplete(state.unshielded.progress);
        const dust = isProgressStrictlyComplete(state.dust.progress);
        logger.info(
          `Wallet sync [${emissionCount}]: shielded=${shielded}, unshielded=${unshielded}, dust=${dust}`,
        );
        if (!shielded) {
          logger.debug(`  shielded.progress: ${JSON.stringify(state.shielded.progress)}`);
        }
        if (!unshielded) {
          logger.debug(`  unshielded.progress: ${JSON.stringify(state.unshielded.progress)}`);
        }
        if (!dust) {
          logger.debug(`  dust.progress: ${JSON.stringify(state.dust.progress)}`);
        }
      }),
      Rx.filter(
        (state: FacadeState) =>
          isProgressStrictlyComplete(state.shielded.progress) &&
          isProgressStrictlyComplete(state.dust.progress) &&
          isProgressStrictlyComplete(state.unshielded.progress),
      ),
      Rx.tap(() => logger.info(`Wallet sync complete after ${emissionCount} emissions`)),
      Rx.timeout({
        each: timeout,
        with: () =>
          Rx.throwError(
            () => new Error(`Wallet sync timeout after ${timeout}ms (${emissionCount} emissions received)`),
          ),
      }),
      Rx.catchError((err) => {
        logger.error(`Wallet sync error: ${err}`);
        return Rx.throwError(() => err);
      }),
    ),
  );
  await saveWalletState(logger, wallet);
  return state;
}

// ---------------------------------------------------------------------------
// Saved wallet state (remote networks)
// ---------------------------------------------------------------------------
// On a long-lived network a sync from genesis takes minutes per wallet, and
// every suite builds its wallets afresh. So after each sync the three
// sub-wallets' state is saved to the gitignored repo-root .wallet-state/,
// keyed by network ID and a hash of the master seed, and the next build of the
// same wallet restores it and syncs only the gap. The local devnet is skipped:
// it starts from a new genesis each time. MIDNIGHT_WALLET_STATE=off turns this
// off.
//
// Each save is stamped with the indexer's host and its tip (height and block
// hash), and a restore checks the stamp first. A network reset can keep the
// genesis hash (Preview's on 6 November 2026 did), so without the check a state
// from the old chain would be restored onto the new one. And indexers number
// events differently (Midnight's retired preprod indexer ran 22 ids ahead of
// Blockfrost's), so a state from another indexer would resume from the wrong
// cursors. If the check fails, the wallet syncs from genesis and the next save
// replaces the file. If the indexer can't be asked, the build fails and the file
// is kept. A version 1 file (from before stamping) is restored as
// before and gets its stamp on the next save.

const STATE_DIR = fileURLToPath(new URL('../../../.wallet-state/', import.meta.url));
const stateFiles = new WeakMap<WalletFacade, { file: string; indexer: string }>();

type SubWalletStates = { shielded: string; unshielded: string; dust: string };
/** Where a state was synced: the indexer's host (never its URL, which can carry a token) and a block on its chain. */
type ChainStamp = { indexer: string; height: number; blockHash: string };
type SavedWalletState = ({ version: 1 } | { version: 2; chain: ChainStamp }) & SubWalletStates;

/**
 * POST a GraphQL query to the indexer. Waits and retries while the indexer is
 * rate limiting or briefly unavailable; throws when it gives no answer.
 */
async function indexerQuery<T>(indexerHttpUrl: string, query: string): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(indexerHttpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(30_000),
    });
    if ((res.status === 429 || res.status === 503) && attempt < 4) {
      const seconds = Math.min(Number(res.headers.get('retry-after') ?? 15) || 1, 60);
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { data } = (await res.json()) as { data?: T | null };
    if (!data) throw new Error('no data in the answer');
    return data;
  }
}

/**
 * Indexers that number events and transactions identically, so a state synced
 * on the second can resume on the first. Checked on preprod in December 2026,
 * when it moved from Blockfrost to Demeter.
 */
const SAME_EVENT_IDS: Record<string, string> = {
  'midnight-preprod.midnight-graphql-m1.dmtr.host': 'midnight-preprod.blockfrost.io',
};

/** The indexer's host without the API key, which Demeter takes as the first label of the host. */
function indexerHost(indexerHttpUrl: string): string {
  return new URL(indexerHttpUrl).host.replace(/^[^.]+\.(?=[^.]+\.[^.]+\.dmtr\.host$)/, '');
}

/** A stamp for the indexer's current tip, or undefined if it can't be read. */
async function readChainStamp(indexerHttpUrl: string): Promise<ChainStamp | undefined> {
  let data: { block?: { height?: number; hash?: string } | null };
  try {
    data = await indexerQuery(indexerHttpUrl, '{ block { height hash } }');
  } catch {
    return undefined;
  }
  const height = data.block?.height;
  const blockHash = data.block?.hash;
  if (typeof height !== 'number' || height <= 0 || typeof blockHash !== 'string') return undefined;
  return { indexer: indexerHost(indexerHttpUrl), height, blockHash };
}

/**
 * Null when `stamp` is from this indexer (or one that numbers events the same)
 * and its block is still on the chain, else why not. Throws when the indexer
 * gives no answer: that says nothing about the state, so it must not cost the
 * wallet its saved state and a sync from genesis.
 */
async function checkChainStamp(indexerHttpUrl: string, stamp: ChainStamp): Promise<string | null> {
  const host = indexerHost(indexerHttpUrl);
  if (stamp.indexer !== host && stamp.indexer !== SAME_EVENT_IDS[host]) {
    return `it was synced against ${stamp.indexer}, not ${host}`;
  }
  let hash: string | undefined;
  try {
    const data = await indexerQuery<{ block?: { hash?: string } | null }>(
      indexerHttpUrl,
      `{ block(offset: { height: ${Math.trunc(stamp.height)} }) { hash } }`,
    );
    hash = data.block?.hash;
  } catch (error) {
    // Not passed on as a cause: a network error names the host, key included.
    const reason = error instanceof Error ? error.message : 'unknown error';
    throw new Error(
      `Could not check the saved wallet state against ${host} (${reason}). The state is kept; try again later.`,
    );
  }
  if (typeof hash !== 'string') return `the indexer has no block ${stamp.height} (was the network reset?)`;
  if (hash !== stamp.blockHash) return `block ${stamp.height} is ${hash}, not ${stamp.blockHash} (was the network reset?)`;
  return null;
}

function stateFileFor(networkId: string, masterSeed: string): string | undefined {
  if (networkId === 'undeployed' || process.env['MIDNIGHT_WALLET_STATE'] === 'off') return undefined;
  const id = createHash('sha256').update(masterSeed).digest('hex').slice(0, 16);
  return join(STATE_DIR, `${networkId}-${id}.json`);
}

/**
 * Turn on the Wallet SDK's `skipLedgerV8DustHistory` for the DUST wallet the
 * builder makes. On a chain that crossed the Ledger 9 fork in place (preprod,
 * Preview, Mainnet), the fork emptied all DUST state and re-emitted live
 * DUST as Ledger 9 events, so a fresh wallet can start at the fork instead of
 * replaying every Ledger 8 DUST event from genesis: the slow part of a first
 * sync. Only fresh starts read it (a restore resumes from its saved cursor),
 * and on a chain that never crossed the fork it changes nothing. The cost is
 * the wallet's Ledger 8 DUST transaction history, which test wallets don't use.
 * testkit's builder keeps its wallet configuration private, so it is set there.
 */
function skipLedgerV8DustHistory(builder: FluentWalletBuilder): void {
  (builder as unknown as { config: { skipLedgerV8DustHistory?: boolean } }).config.skipLedgerV8DustHistory = true;
}

/** The three sub-wallets restored from a snapshot, configured as testkit's WalletFactory configures new ones. */
async function restoreFacade(
  builder: FluentWalletBuilder,
  dustOptions: DustWalletOptions,
  saved: SavedWalletState,
): Promise<WalletFacade> {
  // testkit keeps the builder's wallet configuration private and does not
  // export the function that derives it; reuse it so a restored wallet is
  // configured exactly like a new one.
  const config = (builder as unknown as { config: Parameters<typeof ShieldedWallet>[0] }).config;
  const shielded = ShieldedWallet(config).restore(saved.shielded);
  const unshielded = UnshieldedWallet({
    ...config,
    txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
  } as Parameters<typeof UnshieldedWallet>[0]).restore(saved.unshielded);
  const dust = DustWallet({
    ...config,
    costParameters: {
      ledgerParams: dustOptions.ledgerParams,
      additionalFeeOverhead: dustOptions.additionalFeeOverhead,
      feeBlocksMargin: dustOptions.feeBlocksMargin,
    },
  } as Parameters<typeof DustWallet>[0]).restore(saved.dust);
  return WalletFacade.init({
    configuration: config as Parameters<typeof WalletFacade.init>[0]['configuration'],
    shielded: () => shielded,
    unshielded: () => unshielded,
    dust: () => dust,
  });
}

type BuiltWallet = Awaited<ReturnType<FluentWalletBuilder['buildWithoutStarting']>>;

/**
 * The saved wallet for this seed and network if there is one, else a new one.
 * The new one is built only when needed: with `skipLedgerV8DustHistory` the
 * build searches the indexer's DUST events for the fork, which on a metered
 * indexer can use up a whole minute's budget and starve the sync after it.
 */
async function restoreOrBuild(
  logger: Logger,
  env: EnvironmentConfiguration,
  builder: FluentWalletBuilder,
  dustOptions: DustWalletOptions,
): Promise<BuiltWallet> {
  // testkit keeps the builder's seeds private too.
  const { seeds } = builder as unknown as { seeds: BuiltWallet['seeds'] };
  const file = stateFileFor(env.networkId, seeds.masterSeed);
  const saved = file && existsSync(file) ? await restoreSavedState(logger, env, builder, dustOptions, file) : undefined;
  const built = saved
    ? {
        wallet: saved,
        seeds,
        keystore: createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, env.walletNetworkId),
      }
    : await builder.buildWithoutStarting();
  if (file) stateFiles.set(built.wallet, { file, indexer: env.indexer });
  return built;
}

/**
 * The wallet saved in `file`, or undefined when the file is unreadable or from
 * another chain. Throws when the indexer can't be asked which chain it is on.
 */
async function restoreSavedState(
  logger: Logger,
  env: EnvironmentConfiguration,
  builder: FluentWalletBuilder,
  dustOptions: DustWalletOptions,
  file: string,
): Promise<WalletFacade | undefined> {
  let saved: SavedWalletState;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8')) as SavedWalletState;
  } catch (error) {
    logger.warn(`Could not read ${file} (${String(error)}); syncing from genesis.`);
    return undefined;
  }
  const mismatch = saved.version === 2 ? await checkChainStamp(env.indexer, saved.chain) : null;
  if (mismatch) {
    logger.warn(`Not restoring ${file}: ${mismatch}. Syncing from genesis.`);
    return undefined;
  }
  try {
    const wallet = await restoreFacade(builder, dustOptions, saved);
    logger.info(
      saved.version === 2
        ? `Restored wallet state from ${file} (chain check passed at block ${saved.chain.height}).`
        : `Restored wallet state from ${file} (no chain stamp yet; it gets one on the next save).`,
    );
    return wallet;
  } catch (error) {
    logger.warn(`Could not restore ${file} (${String(error)}); syncing from genesis.`);
    return undefined;
  }
}

/** Save the wallet's state for the next build of the same wallet (no-op on the local devnet). */
export async function saveWalletState(logger: Logger, wallet: WalletFacade): Promise<void> {
  const target = stateFiles.get(wallet);
  if (!target) return;
  const { file } = target;
  const chain = await readChainStamp(target.indexer);
  if (!chain) {
    // An unstamped save could never be checked, so keep the previous file.
    logger.warn(`Could not read the chain tip from the indexer; not saving wallet state to ${file}.`);
    return;
  }
  const saved: SavedWalletState = {
    version: 2,
    chain,
    shielded: await wallet.shielded.serializeState(),
    unshielded: await wallet.unshielded.serializeState(),
    dust: await wallet.dust.serializeState(),
  };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  logger.info(`Saved wallet state to ${file}.`);
}


// ---------------------------------------------------------------------------
// Which wallet a run uses
// ---------------------------------------------------------------------------

/** Genesis-funded seeds on the local `undeployed` devnet. */
export const LOCAL_SEEDS = {
  ALICE: '0000000000000000000000000000000000000000000000000000000000000001',
  BOB: '0000000000000000000000000000000000000000000000000000000000000002',
  CHARLIE: '0000000000000000000000000000000000000000000000000000000000000003',
  DAVE: '000000000000000000000000000000000000000000000000000000000000000d',
} as const;

/** The four wallets a remote run is funded with. */
export type Role = keyof typeof LOCAL_SEEDS;

/**
 * Suite-specific role names and the wallet each one uses. Add your own (say,
 * `ORGANIZER: 'ALICE'`) so a test reads `resolveWallet(network, 'ORGANIZER')`.
 */
const ROLE_ALIASES: Record<string, Role> = {
  ALICE: 'ALICE',
  BOB: 'BOB',
  CHARLIE: 'CHARLIE',
  DAVE: 'DAVE',
};

export interface ResolvedWallet {
  secret: WalletSecret;
  /** The wallet `role` resolved to. */
  role: Role;
}

function readSecret(prefix: string): WalletSecret | null {
  const mnemonic = process.env[`${prefix}_MNEMONIC`]?.trim().replace(/\s+/g, ' ');
  const seed = process.env[`${prefix}_SEED`]?.trim();
  if (mnemonic && seed) throw new Error(`Set only one of ${prefix}_MNEMONIC or ${prefix}_SEED.`);
  if (mnemonic) return { kind: 'mnemonic', value: mnemonic };
  if (seed) {
    if (!/^[0-9a-fA-F]+$/.test(seed) || seed.length % 2 !== 0) {
      throw new Error(`${prefix}_SEED must be a hex string of even length (no 0x prefix).`);
    }
    return { kind: 'seed', value: seed };
  }
  return null;
}

/**
 * The wallet for `role` on `network`: a genesis seed on `local`, otherwise
 * `MIDNIGHT_<NETWORK>_<ROLE>_SEED` or `_MNEMONIC` from the repo-root
 * `.env.<network>` that vitest loads. A suite-specific role (such as
 * ORGANIZER) is looked up under its own name first, then under the wallet it
 * maps to.
 */
export function resolveWallet(network: string, role = 'ALICE'): ResolvedWallet {
  const canonical = ROLE_ALIASES[role.toUpperCase()];
  if (!canonical) {
    throw new Error(`Unknown wallet role '${role}'. Known roles: ${Object.keys(ROLE_ALIASES).join(', ')}.`);
  }
  if (network === 'local') return { secret: { kind: 'seed', value: LOCAL_SEEDS[canonical] }, role: canonical };

  const upper = network.toUpperCase();
  const prefixes = [`MIDNIGHT_${upper}_${role.toUpperCase()}`, `MIDNIGHT_${upper}_${canonical}`];
  for (const prefix of new Set(prefixes)) {
    const secret = readSecret(prefix);
    if (secret) return { secret, role: canonical };
  }
  throw new Error(
    `No wallet for role '${canonical}' on network '${network}'. Set ` +
      `MIDNIGHT_${upper}_${canonical}_SEED (or _MNEMONIC) in the repo-root .env.${network}.`,
  );
}

// ---------------------------------------------------------------------------
// Funding gate for remote runs
// ---------------------------------------------------------------------------
//
// "Synced" is not "funded": a wallet that was never funded is at chain tip
// with no coins. This waits for NIGHT from the faucet, registers it for DUST
// generation, and waits for spendable DUST.
//
// testkit's waitForFunds does the same, but it re-syncs with a fixed 90 s
// timeout after the faucet transfer. Indexers back their progress updates off
// to ~4 min on an idle subscription, so that check can time out although the
// NIGHT has arrived. The DUST wait below is the readiness check instead.

/** How long to wait for a human to visit the faucet, and for DUST to accrue. */
const FUND_TIMEOUT_MS = Number(process.env['MIDNIGHT_FUND_TIMEOUT_MS'] ?? 30 * 60_000);

const hasNight = (s: FacadeState) => Object.values(s.unshielded.balances).some((v) => v > 0n);

/** The indexer's latest block time, or undefined while it can't be read. */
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
const MIN_DUST_SPECKS = BigInt(
  Math.round(Number(process.env['MIDNIGHT_MIN_DUST'] ?? '60') * 1e6),
) * (SPECKS_PER_DUST / 10n ** 6n);

function formatDust(specks: bigint): string {
  return `${specks / SPECKS_PER_DUST}.${(specks % SPECKS_PER_DUST).toString().padStart(15, '0').slice(0, 6)}`;
}

/**
 * Wait until the wallet holds at least `minCoins` spendable DUST coin(s).
 *
 * With `indexerHttpUrl`, also wait until the DUST is worth at least
 * MIN_DUST_SPECKS at the latest block's time, which is when the wallet values
 * it while balancing. DUST accrues after registration, so a freshly registered
 * wallet holds a coin worth almost nothing, too little to pay for a deploy
 * ("could not balance dust"). On a fresh local devnet the DUST exists from
 * genesis but is worth 0 until the first block after genesis.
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
      const blockTime = await latestBlockTime(indexerHttpUrl, Math.min(10_000, deadline - Date.now()));
      const balance = blockTime ? latest.dust.balance(blockTime) : 0n;
      if (balance >= MIN_DUST_SPECKS) break;
      if (Date.now() > deadline) {
        throw new Error(
          `DUST at ${formatDust(balance)}, below ${formatDust(MIN_DUST_SPECKS)}, after ${timeoutMs}ms`,
        );
      }
      if (Date.now() - lastLogged >= 60_000) {
        logger.info(`  DUST ${formatDust(balance)} / ${formatDust(MIN_DUST_SPECKS)}`);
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
   * Register the wallet's NIGHT for DUST generation (default true). Pass false
   * for a wallet that must hold NIGHT but no DUST, such as a sponsored user.
   */
  registerDust?: boolean;
  /** Names the wallet in log lines. */
  label?: string;
}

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
 * crossing a protocol boundary (midnight-examples#93). `waitForFunding`
 * waits for the facade to settle before registering, but a crossing can
 * still land between that read and this call — so retry over a few blocks
 * as a backstop.
 */
async function registerNightUtxosForDustGenerationRetrying<T>(
  logger: Logger,
  label: string,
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
        `${label}: DUST registration hit ProtocolVersionMismatchError (attempt ${attempt}/${DUST_REGISTRATION_RETRY_ATTEMPTS}); retrying in ${DUST_REGISTRATION_RETRY_DELAY_MS}ms`,
      );
      await new Promise((resolve) => {
        setTimeout(resolve, DUST_REGISTRATION_RETRY_DELAY_MS);
      });
    }
  }
  throw lastError;
}

/**
 * Hold until the wallet can pay for transactions on a remote network. Returns
 * at once when it already can, so only a new wallet sees the faucet prompt.
 */
export async function waitForNightThenDust(
  logger: Logger,
  wallet: WalletFacade,
  keystore: UnshieldedKeystore,
  envConfig: EnvironmentConfiguration,
  faucet: string,
  { registerDust = true, label = 'wallet' }: FundingGateOptions = {},
): Promise<void> {
  const address = String(keystore.getBech32Address());
  // Bounded peek: if state() hasn't emitted yet, assume "not funded" and fall
  // into the wait below, which has its own timeout.
  const current = await Rx.firstValueFrom(
    wallet.state().pipe(
      Rx.timeout({ each: 30_000, with: () => Rx.of(null) }),
      Rx.catchError(() => Rx.of(null)),
    ),
  );
  if (current === null || !hasNight(current)) {
    logger.info(`Fund ${label} with tNIGHT at ${faucet}; the run continues once it arrives.`);
    logger.info(`  address: ${address}`);
    if (!registerDust) logger.info('  This wallet must NOT have DUST delegated: send tNIGHT only.');
    await Rx.firstValueFrom(
      wallet.state().pipe(
        Rx.filter(hasNight),
        Rx.take(1),
        Rx.timeout({
          each: FUND_TIMEOUT_MS,
          with: () => Rx.throwError(() => new Error(`No NIGHT at ${address} within ${FUND_TIMEOUT_MS}ms`)),
        }),
      ),
    );
  }

  if (!registerDust) {
    logger.info(`${label}: NIGHT present; not registering it for DUST, by design.`);
    return;
  }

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
              `${label}: wallets still crossing a protocol boundary after ${FUND_TIMEOUT_MS}ms${behind}`,
            );
          }),
      }),
    ),
  );
  const night = unshieldedToken().raw;
  const unregistered = state.unshielded.availableCoins.filter(
    (coin) => coin.utxo.type === night && !coin.meta.registeredForDustGeneration,
  );
  if (state.dust.balance(new Date()) === 0n && unregistered.length > 0) {
    logger.info(`${label}: registering ${unregistered.length} NIGHT UTXO(s) for DUST generation...`);
    const recipe = await registerNightUtxosForDustGenerationRetrying(
      logger,
      label,
      () =>
        wallet.registerNightUtxosForDustGeneration(
          unregistered,
          keystore.getPublicKey(),
          (payload) => keystore.signDataAsync(payload),
        ),
    );
    const txId = await wallet.submitTransaction(await wallet.finalizeRecipe(recipe));
    logger.info(`${label}: DUST registration submitted (${txId}).`);
  }
  await waitForDust(logger, wallet, 1, FUND_TIMEOUT_MS, envConfig.indexer);
  logger.info(`${label}: funded and ready.`);
}

export interface StartWalletOptions {
  /** `local`, `preview`, `preprod`, ...: picks the seed and the funding gate. */
  network: string;
  /** The wallet to use (see resolveWallet). Defaults to ALICE. */
  role?: string;
  /** Faucet URL printed while a remote wallet waits for funds. */
  faucet: string;
  /** How long the first sync may take. */
  syncTimeoutMs: number;
}

/**
 * Build, start and sync the wallet for `role`, and on a remote network hold
 * until it has NIGHT and DUST (synced is not funded: a wallet with no DUST
 * fails its first submit). Call it once per wallet a suite needs:
 *
 *   const bob = await startWallet(logger, envConfig, { network, role: 'BOB', faucet, syncTimeoutMs });
 */
export async function startWallet(
  logger: Logger,
  env: EnvironmentConfiguration,
  { network, role, faucet, syncTimeoutMs }: StartWalletOptions,
): Promise<MidnightWalletProvider> {
  const setup = resolveWallet(network, role);
  const w = await MidnightWalletProvider.build(logger, env, setup.secret);
  await w.start();
  await syncWallet(logger, w.wallet, syncTimeoutMs);
  if (network !== 'local') {
    await waitForNightThenDust(logger, w.wallet, w.unshieldedKeystore, env, faucet, { label: setup.role });
  }
  return w;
}
