// Which chain, and which indexer, a saved wallet state belongs to.
//
// A network can be reset to a new chain that keeps the old genesis hash
// (Preview, 6 November 2026), so genesis can't tell two chains apart. A block
// further along can: the saved state records the indexer's tip height and the
// hash there, and a restore checks the block at that height still has that
// hash. The state also records the indexer's host, because the wallet resumes
// by event id and indexers number events differently (Midnight's retired preprod
// indexer ran 22 ids ahead of Blockfrost's), so cursors don't transfer, except
// between the indexers in SAME_EVENT_IDS.

/** Where a saved wallet state was synced: the indexer's host and a block on its chain. */
export interface ChainStamp {
  /** The indexer's host, without the API key Demeter puts in it, so no key is written down. */
  indexer: string;
  height: number;
  blockHash: string;
}

/**
 * POST a GraphQL query to the indexer. Waits and retries while the indexer is
 * rate limiting or briefly unavailable; throws when it gives no answer.
 */
async function indexerQuery<T>(indexerHttpUrl: string, query: string, fetchImpl: typeof fetch): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetchImpl(indexerHttpUrl, {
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

async function blockHashAt(
  indexerHttpUrl: string,
  height: number,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  const data = await indexerQuery<{ block?: { hash?: string } | null }>(
    indexerHttpUrl,
    `{ block(offset: { height: ${Math.trunc(height)} }) { hash } }`,
    fetchImpl,
  );
  return data.block?.hash;
}

/** The hash of the block at `height`, or undefined when there is none or the indexer can't be read. */
export async function getBlockHash(
  indexerHttpUrl: string,
  height: number,
  fetchImpl: typeof fetch = fetch,
): Promise<string | undefined> {
  return blockHashAt(indexerHttpUrl, height, fetchImpl).catch(() => undefined);
}

/** A stamp for the indexer's current tip, or undefined if it can't be read. */
export async function readChainStamp(
  indexerHttpUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ChainStamp | undefined> {
  let data: { block?: { height?: number; hash?: string } | null };
  try {
    data = await indexerQuery(indexerHttpUrl, '{ block { height hash } }', fetchImpl);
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
export async function checkChainStamp(
  indexerHttpUrl: string,
  stamp: ChainStamp,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const host = indexerHost(indexerHttpUrl);
  if (stamp.indexer !== host && stamp.indexer !== SAME_EVENT_IDS[host]) {
    return `it was synced against ${stamp.indexer}, not ${host}`;
  }
  let hash: string | undefined;
  try {
    hash = await blockHashAt(indexerHttpUrl, stamp.height, fetchImpl);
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
