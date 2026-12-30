// Read-only: syncs one wallet and prints its balances. Sends no transaction.
//   MIDNIGHT_NETWORK=custom  (UmbraDB, from .env.custom.umbradb)  or  preprod  (Blockfrost, the comparison)
//   vite-node experimental/umbradb/scripts/sync.ts ALICE BOB
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import pino from 'pino';
import * as Rx from 'rxjs';

const network = process.env['MIDNIGHT_NETWORK'] ?? 'custom';
const envFile = fileURLToPath(new URL(`../../../.env.${network === 'custom' ? 'custom.umbradb' : network}`, import.meta.url));
for (const [k, v] of Object.entries(parseEnv(readFileSync(envFile, 'utf8')))) process.env[k] ??= v;
(globalThis as { WebSocket: unknown }).WebSocket = WebSocket;

const { getConfig } = await import('../../../examples/hello-world/src/config.js');
const { buildWallet, resolveWallet, syncWallet } = await import('../../../examples/hello-world/src/wallet.js');
const logger = pino({ level: 'info' }, pino.destination(2));
const c = getConfig();
const env = { ...c, walletNetworkId: c.networkId };

for (const role of process.argv.slice(2) as ('ALICE' | 'BOB')[]) {
  const started = Date.now();
  const w = await buildWallet(logger, env as never, resolveWallet(network, role)!);
  await w.start(false);
  await syncWallet(logger, w.wallet, 30 * 60_000);
  const s = await Rx.firstValueFrom(w.wallet.state());
  const text = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
  console.log(
    JSON.stringify(
      {
        source: process.env['MIDNIGHT_UMBRADB_URL'] ? 'umbradb' : 'blockfrost',
        role,
        seconds: (Date.now() - started) / 1000,
        address: String(w.unshieldedKeystore.getBech32Address()),
        unshielded: s.unshielded.balances,
        shielded: s.shielded.balances,
        dustCoins: s.dust.availableCoins.length,
        dust: s.dust.balance(new Date()),
      },
      text,
    ),
  );
  await w.stop();
}
