// This file is part of example-shielded-chips.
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

// The short suite: what `npm test`, `npm run test:local` and CI run.
//
// It does each kind of shielded-token operation once, with two wallets (Alice
// is the house, Bob a player) and as few transactions as that takes:
//
//   mint        to the caller's wallet, to another wallet, to the contract
//   receive     a coin the contract stores, and one it keeps only a commitment to
//   merge, send two contract-held coins paid out to a wallet as one
//   burn        a coin received in the same call, and part of a stored coin
//
// Each contract-held coin is also followed to its next use, so a wrong Merkle
// index or a lost change coin fails here.
//
// Left to the full suite (`npm run test:full`: roulette.test.ts and
// privacy.test.ts): the losing player, `forfeit` and `houseClaimMatch`, the
// other rejected calls, and the privacy claims checked one by one.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { deployContract, submitCallTx } from '@midnightntwrk/midnight-js-contracts';
import {
  type ContractAddress,
  ContractState,
  encodeCoinPublicKey,
} from '@midnightntwrk/midnight-js-protocol/v9/compact-runtime';
import type { EnvironmentConfiguration } from '@midnightntwrk/testkit-js';
import pino from 'pino';
import { WebSocket } from 'ws';

import {
  BetState,
  type ChipsImpureCircuits,
  chipsLedger,
  chipsZkConfigPath,
  Color,
  CompiledChipsContract,
  CompiledRouletteContract,
  type RouletteImpureCircuits,
  rouletteLedger,
  rouletteZkConfigPath,
} from '../../contract/index.js';
import { createRoulettePrivateState, rememberEscrow } from '../../contract/witnesses.js';
import { getConfig } from '../config.js';
import { buildProviders, ledgerState, type ShieldedChipsProviders } from '../providers.js';
import { type MidnightWalletProvider, startWallet } from '../wallet.js';
import {
  contractCoinMtIndex,
  domainSeparator,
  encryptionKeys,
  freshCoin,
  mintNonce,
  recipientOf,
  shieldedCoins,
  type TokenColor,
  tokenColor,
  waitForShieldedBalance,
} from './coins.js';

// Required for GraphQL subscriptions in Node.js
// @ts-expect-error WebSocket global assignment for apollo
globalThis.WebSocket = WebSocket;

const logger = pino({
  level: process.env['LOG_LEVEL'] ?? 'info',
  transport: { target: 'pino-pretty' },
});

const network = process.env['MIDNIGHT_NETWORK'] ?? 'local';
const isRemote = network !== 'local';
const syncTimeoutMs = Number(
  process.env['MIDNIGHT_SYNC_TIMEOUT_MS'] ?? (isRemote ? 60 * 60_000 : 10 * 60_000),
);

const CHIP_DOMAIN = domainSeparator('roulette:chip:');
const BET = 100n;
const WINNING_NUMBER = 1n; // 1 is RED on a single-zero wheel, so Bob's RED bet wins.

/** One person in the round: a wallet, a secret, and a provider set per contract. */
type Player = {
  wallet: MidnightWalletProvider;
  privateState: ReturnType<typeof createRoulettePrivateState>;
  chips: ShieldedChipsProviders;
  roulette: ShieldedChipsProviders;
};

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

describe(`Shielded chips, short suite (${network})`, () => {
  const config = getConfig();

  let alice: Player;
  let bob: Player;
  let chipsAddress: ContractAddress;
  let rouletteAddress: ContractAddress;
  let color: TokenColor;

  // Set by the bet and the claim, for the privacy check after them.
  let betNonce: Uint8Array;
  let payoutNonce: Uint8Array;

  async function startPlayer(role: 'ALICE' | 'BOB'): Promise<Player> {
    const env: EnvironmentConfiguration = {
      walletNetworkId: config.networkId,
      networkId: config.networkId,
      indexer: config.indexer,
      indexerWS: config.indexerWS,
      node: config.node,
      nodeWS: config.nodeWS,
      faucet: config.faucet,
      proofServer: config.proofServer,
    };
    const wallet = await startWallet(logger, env, { network, role, faucet: config.faucet, syncTimeoutMs });
    const secret = () => new Uint8Array(randomBytes(32));
    return {
      wallet,
      privateState: createRoulettePrivateState(secret(), secret()),
      chips: buildProviders(wallet, chipsZkConfigPath, config, `short-chips-${role}`),
      roulette: buildProviders(wallet, rouletteZkConfigPath, config, `short-roulette-${role}`),
    };
  }

  const PRIVATE_STATE_ID = 'shielded-chips';

  /** Calls a chips circuit as `who`. `mint` and `burn` can pay either wallet, so both keys go along. */
  async function callChips(who: Player, circuitId: keyof ChipsImpureCircuits<unknown>, args: unknown[]) {
    logger.info(`chips.${circuitId}...`);
    return submitCallTx(who.chips, {
      compiledContract: CompiledChipsContract,
      contractAddress: chipsAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args: args as never,
      additionalCoinEncPublicKeyMappings: encryptionKeys(alice.wallet, bob.wallet),
    });
  }

  async function callRoulette(who: Player, circuitId: keyof RouletteImpureCircuits<unknown>, args: unknown[]) {
    logger.info(`roulette.${circuitId}...`);
    return submitCallTx(who.roulette, {
      compiledContract: CompiledRouletteContract,
      contractAddress: rouletteAddress,
      privateStateId: PRIVATE_STATE_ID,
      circuitId,
      args: args as never,
    });
  }

  const readChips = async () =>
    chipsLedger(ledgerState(await alice.chips.publicDataProvider.queryContractState(chipsAddress)));
  const readRoulette = async () =>
    rouletteLedger(ledgerState(await alice.roulette.publicDataProvider.queryContractState(rouletteAddress)));

  /** Waits until `who`'s wallet holds exactly `amount` chips: the last transaction has reached it. */
  const expectChips = (who: Player, amount: bigint) =>
    waitForShieldedBalance(who.wallet, color, amount, { logger });

  /** Everything both contracts have on chain, as the indexer serves it, in hex. */
  async function publicStateHex(): Promise<string> {
    const states = await Promise.all(
      [chipsAddress, rouletteAddress].map((a) => alice.chips.publicDataProvider.queryContractState(a)),
    );
    return states
      .map((read) => {
        if (read?.contractState.era !== 'v9') throw new Error('expected a ledger 9 contract state');
        return hex(read.contractState.deserialize({ v9: ContractState }).serialize());
      })
      .join('|');
  }

  beforeAll(async () => {
    alice = await startPlayer('ALICE');
    bob = await startPlayer('BOB');
  });

  afterAll(async () => {
    await alice?.wallet.stop();
    await bob?.wallet.stop();
  });

  // Everything above is harness setup. Your tests begin here.

  it('mints chips to the house and to a player', async () => {
    const deployed = await deployContract(alice.chips, {
      compiledContract: CompiledChipsContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: alice.privateState,
      args: ['Roulette Chips', 'CHIP', 0n, CHIP_DOMAIN],
    });
    chipsAddress = deployed.deployTxData.public.contractAddress;
    color = tokenColor(CHIP_DOMAIN, chipsAddress);
    await bob.chips.privateStateProvider.forContract(chipsAddress).set(PRIVATE_STATE_ID, bob.privateState);

    // One 200 coin for Alice, so her deposit below has to make change.
    await callChips(alice, 'mint', [recipientOf(alice.wallet), 2n * BET, mintNonce()]);
    await callChips(alice, 'mint', [recipientOf(bob.wallet), BET, mintNonce()]);

    // The wallets recognise the coins only if the color derived off chain is
    // the one the contract minted.
    await expectChips(alice, 2n * BET);
    await expectChips(bob, BET);
    expect((await readChips())._totalMinted).toEqual(3n * BET);
  });

  it('only the house can mint', async () => {
    // Rejected while the call is built, so there is no transaction.
    await expect(callChips(bob, 'mint', [recipientOf(bob.wallet), 1n, mintNonce()])).rejects.toThrow(
      /Only the house/,
    );
  });

  it('the contract receives a coin and stores it', async () => {
    const deployed = await deployContract(alice.roulette, {
      compiledContract: CompiledRouletteContract,
      privateStateId: PRIVATE_STATE_ID,
      initialPrivateState: alice.privateState,
      args: [WINNING_NUMBER, color.bytes],
    });
    rouletteAddress = deployed.deployTxData.public.contractAddress;

    const match = freshCoin(color, BET);
    await callRoulette(alice, 'houseDeposit', [match]);

    // Alice paid 100 from a 200 coin: the other 100 came back as change.
    await expectChips(alice, BET);
    const { houseCoins } = await readRoulette();
    expect(houseCoins.size()).toEqual(1n);
    expect(houseCoins.lookup(match.nonce).value).toEqual(BET);

    // A stored coin is public, nonce included. This also proves the search in
    // the privacy check below can find a nonce when there is one.
    expect(await publicStateHex()).toContain(hex(match.nonce));
  });

  it('the contract receives a coin and keeps only a commitment to it', async () => {
    const coin = freshCoin(color, BET);
    betNonce = coin.nonce;
    const privateStates = bob.roulette.privateStateProvider.forContract(rouletteAddress);
    await privateStates.set(PRIVATE_STATE_ID, bob.privateState);

    const tx = await callRoulette(bob, 'betColor', [coin, Color.RED]);

    // The contract doesn't store the coin, so Bob records it, with its place in
    // the Merkle tree, to be able to claim.
    const mt_index = await contractCoinMtIndex(config.indexer, tx.public, coin, rouletteAddress);
    await privateStates.set(PRIVATE_STATE_ID, rememberEscrow(bob.privateState, { ...coin, mt_index }));

    await expectChips(bob, 0n);
    const state = await readRoulette();
    expect(state.betCommits.size()).toEqual(1n);
    const [[player]] = [...state.betCommits] as [[Uint8Array, Uint8Array]];
    expect(state.betValues.lookup(player)).toEqual(BET);
  });

  it('the contract merges two coins it holds and pays the winner', async () => {
    await callRoulette(alice, 'revealWinningNumber', [WINNING_NUMBER]);
    const revealed = await readRoulette();
    expect(revealed.betState).toEqual(BetState.CLOSED);
    expect(revealed.winningColor).toEqual(Color.RED);

    const [[matchKey]] = [...revealed.houseCoins] as [[Uint8Array, unknown]];
    await callRoulette(bob, 'claimWinnings', [matchKey]);

    // Bob's bet and the house's match arrive as one coin.
    await expectChips(bob, 2n * BET);
    const coins = await shieldedCoins(bob.wallet, color);
    expect(coins.map((c) => c.value)).toEqual([2n * BET]);
    payoutNonce = coins[0]!.nonce;

    const paid = await readRoulette();
    expect(paid.paidWinners.size()).toEqual(1n);
    expect(paid.houseCoins.size()).toEqual(0n);
    expect(paid.betCommits.size()).toEqual(0n);
  });

  it("nothing on chain links the player's coins or wallet to the bet", async () => {
    const onChain = await publicStateHex();
    expect(onChain).not.toContain(hex(betNonce));
    expect(onChain).not.toContain(hex(payoutNonce));
    expect(onChain).not.toContain(hex(encodeCoinPublicKey(bob.wallet.getCoinPublicKey())));
  });

  it('burns part of a coin received in the same call and refunds the rest', async () => {
    await callChips(alice, 'burn', [freshCoin(color, BET), 50n]);

    await expectChips(alice, BET - 50n);
    const supply = await readChips();
    expect(supply._totalBurned).toEqual(50n);
    expect(supply._totalMinted).toEqual(3n * BET);
  });

  it('mints to the contract, then burns part of that coin and stores the change', async () => {
    await callChips(alice, 'mintToTreasury', [60n, mintNonce()]);
    const minted = [...(await readChips())._treasury];
    expect(minted.map(([, coin]) => coin.value)).toEqual([60n]);

    await callChips(alice, 'burnFromTreasury', [minted[0]![0], 25n]);

    const after = await readChips();
    expect([...after._treasury].map(([, coin]) => coin.value)).toEqual([35n]);
    expect(after._totalMinted).toEqual(3n * BET + 60n);
    expect(after._totalBurned).toEqual(50n + 25n);
  });
});
