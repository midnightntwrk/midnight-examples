import type { EnvironmentConfiguration } from '@midnightntwrk/testkit-js';
import { unshieldedToken } from '@midnightntwrk/midnight-js-protocol/v9';
import type { FacadeState, UnshieldedKeystore, WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { Logger } from 'pino';
import * as Rx from 'rxjs';
import { waitForNightThenDust } from './funding.js';

const NIGHT = unshieldedToken().raw;
const OTHER = 'ab'.repeat(32);
const FAUCET = 'https://faucet.example.test/';

type Balances = Record<string, bigint>;

/** Starts the gate on a wallet holding `balances`, without the DUST steps. */
function startGate(balances: Balances) {
  const stateWith = (b: Balances) => ({ unshielded: { balances: b } }) as unknown as FacadeState;
  const states = new Rx.BehaviorSubject(stateWith(balances));
  const lines: string[] = [];
  let done = false;
  const gate = waitForNightThenDust(
    { info: (line: string) => lines.push(line) } as unknown as Logger,
    { state: () => states } as unknown as WalletFacade,
    { getBech32Address: () => 'mn_addr_test' } as unknown as UnshieldedKeystore,
    {} as EnvironmentConfiguration,
    FAUCET,
    { registerDust: false },
  ).then(() => {
    done = true;
  });
  return {
    gate,
    receive: (b: Balances) => states.next(stateWith(b)),
    isDone: () => done,
    prompted: () => lines.some((line) => line.includes(FAUCET)),
  };
}

/** Lets every pending promise callback run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('waitForNightThenDust', () => {
  it('returns without the faucet prompt when the wallet has NIGHT', async () => {
    const run = startGate({ [NIGHT]: 1n, [OTHER]: 5n });
    await run.gate;
    expect(run.prompted()).toBe(false);
  });

  it.each<[string, Balances]>([
    ['no tokens', {}],
    ['only another unshielded token', { [OTHER]: 5n }],
    ['another token and a NIGHT balance of 0', { [OTHER]: 5n, [NIGHT]: 0n }],
  ])('asks for NIGHT and waits for it when the wallet has %s', async (_, balances) => {
    const run = startGate(balances);
    await settle();
    expect(run.prompted()).toBe(true);
    expect(run.isDone()).toBe(false);

    // More of another token is still not NIGHT.
    run.receive({ ...balances, [OTHER]: 9n });
    await settle();
    expect(run.isDone()).toBe(false);

    run.receive({ ...balances, [NIGHT]: 1n });
    await run.gate;
  });
});
