export type NetworkConfig = {
  networkId: string;
  indexer: string;
  indexerWS: string;
  node: string;
  nodeWS: string;
  proofServer: string;
  // Human-facing faucet page for topping up test wallets. Not a programmatic
  // drip endpoint — the tests assume seeds in .env.<network> are pre-funded.
  faucet: string;
};

export const LOCAL_CONFIG: NetworkConfig = {
  networkId: 'undeployed',
  indexer: 'http://127.0.0.1:8088/api/v4/graphql',
  indexerWS: 'ws://127.0.0.1:8088/api/v4/graphql/ws',
  node: 'http://127.0.0.1:9944',
  nodeWS: 'ws://127.0.0.1:9944',
  proofServer: 'http://127.0.0.1:6300',
  faucet: '',
};

export const PREVIEW_CONFIG: NetworkConfig = {
  networkId: 'preview',
  indexer: 'https://indexer.preview.midnight.network/api/v4/graphql',
  indexerWS: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  node: 'https://rpc.preview.midnight.network',
  nodeWS: 'wss://rpc.preview.midnight.network',
  proofServer: process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300',
  faucet: 'https://midnight-tmnight-preview.nethermind.dev/',
};

// Preprod goes through Demeter, which rejects every request without an API key
// and has a separate key for its indexer and its node RPC. The SDK's indexer,
// wallet and node clients only take URLs, so each key goes in as the first label
// of the host. They are read from the variables below (set them in the
// gitignored repo-root .env.preprod) and must never be written into a source file.
//
// Demeter numbers ledger events and transactions as Blockfrost did, so wallet
// state saved on Blockfrost still restores (see chain-identity.ts).
export function withDemeterKey(url: string, key: string): string {
  return url.replace('://', `://${key}.`);
}

/** Hide the Demeter key in a URL so it can be logged or shown. */
export function redactUrl(url: string): string {
  return url.replace(/:\/\/[^./]+(?=\.[^./]+\.[^./]+\.dmtr\.host)/g, '://<redacted>');
}

// Built on demand rather than at import time so it sees the env that vitest
// (or the caller's shell) loads from .env.preprod.
export function preprodConfig(): NetworkConfig {
  const graphqlKey = process.env['DEMETER_MIDNIGHT_GRAPHQL_API_KEY']?.trim();
  const rpcKey = process.env['DEMETER_MIDNIGHT_RPC_API_KEY']?.trim();
  if (!graphqlKey || !rpcKey) {
    throw new Error(
      'Preprod needs DEMETER_MIDNIGHT_GRAPHQL_API_KEY and DEMETER_MIDNIGHT_RPC_API_KEY. Add them ' +
        'to the repo-root .env.preprod (gitignored) or export them in your shell.',
    );
  }
  return {
    networkId: 'preprod',
    indexer: withDemeterKey('https://midnight-preprod.midnight-graphql-m1.dmtr.host/api/v4/graphql', graphqlKey),
    indexerWS: withDemeterKey('wss://midnight-preprod.midnight-graphql-m1.dmtr.host/api/v4/graphql/ws', graphqlKey),
    node: withDemeterKey('https://midnight-preprod.midnight-rpc-m1.dmtr.host/', rpcKey),
    nodeWS: withDemeterKey('wss://midnight-preprod.midnight-rpc-m1.dmtr.host/', rpcKey),
    proofServer: process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300',
    faucet: 'https://midnight-tmnight-preprod.nethermind.dev/',
  };
}

export function getConfig(network = process.env['MIDNIGHT_NETWORK'] ?? 'local'): NetworkConfig {
  if (network === 'local') return LOCAL_CONFIG;
  if (network === 'preview') return PREVIEW_CONFIG;
  if (network === 'preprod') return preprodConfig();
  throw new Error(
    `Unknown network: ${network}. Supported: 'local', 'preview', 'preprod'.`,
  );
}
