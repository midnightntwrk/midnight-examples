// This file is part of example-silent-auction.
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

// In-memory tests for the rules around the reserve price: who can claim, when,
// and that the reveal happens once. No network and no proofs.
// `npm run compile:fast` then `npm run test:sim`.
//
// The simulator runs the circuits but not the ledger's token accounting, so it
// doesn't notice a contract paying out more than it holds. The devnet suite in
// silent-auction.test.ts checks the real balances.

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Sim, expectRejects } from './sim.js';
import { AuctionState, Contract, ledger } from '../../contract/managed/silent-auction/contract/index.js';
import { createSilentAuctionPrivateState, witnesses } from '../../contract/witnesses.js';

const bytes32 = () => new Uint8Array(randomBytes(32));
const participant = () => createSilentAuctionPrivateState(bytes32(), bytes32());

const ORGANIZER = participant();
const LOW_BIDDER = participant();
const HIGH_BIDDER = participant();
const RESERVE = 100n;

const address = () => ({ bytes: bytes32() });

// An auction closed by its organizer after these bids. LOW_BIDDER bids first,
// then HIGH_BIDDER, so a single bid comes from HIGH_BIDDER.
async function closedAuction(reserve: bigint, bids: bigint[]) {
  const sim = await Sim.deploy({
    contract: new Contract(witnesses),
    ledger,
    privateState: ORGANIZER,
    args: [reserve, 10n, address()],
  });
  await sim.call('receiveTokens');
  const bidders = [LOW_BIDDER, HIGH_BIDDER].slice(-bids.length);
  for (const [i, amount] of bids.entries()) {
    sim.privateState = bidders[i]!;
    await sim.call('bid', amount);
  }
  sim.privateState = ORGANIZER;
  await sim.call('closeAuction');
  return sim;
}

describe('silent auction reserve price (in memory)', () => {
  it.each([
    ['below', [3n, 5n]],
    ['above', [3n, 150n]],
  ])('rejects a claim before the reveal, with the highest bid %s the reserve', async (_, bids) => {
    const sim = await closedAuction(RESERVE, bids);
    sim.privateState = HIGH_BIDDER;
    await expectRejects(() => sim.call('claimWin', address()), 'The reserve price has not been revealed');
    expect(sim.ledger().auctionState).toBe(AuctionState.CLOSED);
  });

  it('rejects a claim when the highest bid is below the revealed reserve', async () => {
    const sim = await closedAuction(RESERVE, [3n, RESERVE - 1n]);
    const { ledger: l } = await sim.call('revealWin', RESERVE);
    expect(l.publicPrice).toBe(RESERVE);

    sim.privateState = HIGH_BIDDER;
    await expectRejects(() => sim.call('claimWin', address()), 'The highest bid did not meet the reserve price');
    expect(sim.ledger().auctionState).toBe(AuctionState.REVEALED);
  });

  it('lets a highest bid equal to the reserve claim', async () => {
    const sim = await closedAuction(RESERVE, [3n, RESERVE]);
    await sim.call('revealWin', RESERVE);
    sim.privateState = HIGH_BIDDER;
    const { ledger: l } = await sim.call('claimWin', address());
    expect(l.auctionState).toBe(AuctionState.PAID);
  });

  it.each([
    ['met', [3n, 150n]],
    ['not met', [3n, 5n]],
  ])('rejects a second reveal, with the reserve %s', async (_, bids) => {
    const sim = await closedAuction(RESERVE, bids);
    await sim.call('revealWin', RESERVE);
    await expectRejects(() => sim.call('revealWin', RESERVE), 'The auction is not awaiting a reveal');
  });

  it('refunds the organizer when there are no bids, even with a reserve of 0', async () => {
    const sim = await closedAuction(0n, []);
    await sim.call('revealWin', 0n);
    // The deposit and the NFT both leave the contract.
    const { unshieldedOutputs } = sim.lastContext!.callContext.currentQueryContext.effects;
    expect([...unshieldedOutputs.values()].sort()).toEqual([1n, 50n]);
  });
});
