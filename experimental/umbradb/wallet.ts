// Builds the wallet facade of the examples on UmbraDB instead of a GraphQL indexer, after UmbraDB's own example:
// https://github.com/midnight-experiments/umbra-midnight-wallet-poc/blob/main/terminal-cli-example/index.mjs

import type { EnvironmentConfiguration, FluentWalletBuilder } from '@midnightntwrk/testkit-js';
import {
  createKeystore,
  PublicKey,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk';
import { connect, indexerPlaceholder, umbraWallet } from '@midnightntwrk/wallet-sdk-umbradb-sync';

/** The UmbraDB server to read, or undefined to use the normal indexer. */
export const umbradbUrl = (): string | undefined => process.env['MIDNIGHT_UMBRADB_URL']?.trim() || undefined;

type Built = Awaited<ReturnType<FluentWalletBuilder['buildWithoutStarting']>>;

/**
 * An un-started facade with the seeds and settings of a testkit builder: the counterpart of `buildWithoutStarting`,
 * which would build the GraphQL sub-wallets. testkit keeps both fields private, so they are read through a cast.
 */
export async function buildUmbraFacade(
  url: string,
  env: EnvironmentConfiguration,
  builder: FluentWalletBuilder,
): Promise<Built> {
  type Configuration = Parameters<typeof WalletFacade.init>[0]['configuration'];
  const { seeds, config } = builder as unknown as { seeds: Built['seeds']; config: Configuration };
  const keystore = createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, env.networkId as never);

  const connection = await connect({ umbradbUrl: url, nodeRpcUrl: env.node, networkId: env.networkId as never });
  const umbra = umbraWallet(connection);
  const wallet = await WalletFacade.init({
    configuration: { ...config, indexerClientConnection: indexerPlaceholder },
    unshielded: (c) => umbra.unshielded(c).startWithPublicKey(PublicKey.fromKeyStore(keystore)),
    shielded: (c) => umbra.shielded(c).startWithSeed(seeds.shielded),
    dust: (c) => umbra.dust(c).startWithSeed(seeds.dust),
    transactionLifecycleService: umbra.transactionLifecycleService,
    fetchBlockData: umbra.fetchBlockData,
  });

  // The facade does not own the connection, and an open one keeps the process alive.
  const stop = wallet.stop.bind(wallet);
  wallet.stop = async () => {
    await stop();
    await connection.close();
  };
  return { wallet, seeds, keystore };
}

/** The latest block's time, as `latestBlockTime` of the examples reads it from the indexer. */
export async function umbraLatestBlockTime(url: string, timeoutMs: number): Promise<Date | undefined> {
  try {
    const res = await fetch(new URL('/chain/head', url), { signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    const { blockTime } = (await res.json()) as { blockTime?: string };
    return blockTime === undefined ? undefined : new Date(blockTime);
  } catch {
    return undefined;
  }
}
