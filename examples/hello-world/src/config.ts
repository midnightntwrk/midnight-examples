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
  proofServer: process.env['MIDNIGHT_PROOF_SERVER'] ?? 'http://127.0.0.1:6300',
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
function withDemeterKey(url: string, key: string): string {
  return url.replace('://', `://${key}.`);
}

// Built on demand rather than at import time so it sees the env that vitest
// loads from .env.preprod.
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

// A network that exists only in env: e.g. a private or short-lived network whose
// endpoints arrive late. Set these in the gitignored repo-root .env.custom (see
// .env.custom.example), or in the file named by MIDNIGHT_ENV_FILE, which is
// layered on top of it (vitest.config.ts). Built on demand so it sees that env.
export function customConfig(): NetworkConfig {
  const required = [
    'MIDNIGHT_NETWORK_ID',
    'MIDNIGHT_NODE',
    'MIDNIGHT_NODE_WS',
    'MIDNIGHT_INDEXER',
    'MIDNIGHT_INDEXER_WS',
  ] as const;
  const value = (name: string): string | undefined => process.env[name]?.trim() || undefined;
  const missing = required.filter((name) => value(name) === undefined);
  if (missing.length > 0) {
    throw new Error(
      `MIDNIGHT_NETWORK=custom needs ${missing.join(', ')}. Set them in the repo-root ` +
        '.env.custom (see .env.custom.example), in the file named by MIDNIGHT_ENV_FILE, ' +
        'or in your shell.',
    );
  }
  return {
    networkId: value('MIDNIGHT_NETWORK_ID')!,
    indexer: value('MIDNIGHT_INDEXER')!,
    indexerWS: value('MIDNIGHT_INDEXER_WS')!,
    node: value('MIDNIGHT_NODE')!,
    nodeWS: value('MIDNIGHT_NODE_WS')!,
    proofServer: value('MIDNIGHT_PROOF_SERVER') ?? 'http://127.0.0.1:6300',
    faucet: value('MIDNIGHT_FAUCET') ?? '',
  };
}

export function getConfig(): NetworkConfig {
  const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
  if (network === 'local') return LOCAL_CONFIG;
  if (network === 'preview') return PREVIEW_CONFIG;
  if (network === 'preprod') return preprodConfig();
  if (network === 'custom') return customConfig();
  throw new Error(
    `Unknown network: ${network}. Supported: 'local', 'preview', 'preprod', 'custom'.`,
  );
}
