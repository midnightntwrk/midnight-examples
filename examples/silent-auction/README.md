# Silent Auction Example

A "silent" auction for a single NFT. The organizer commits to a secret reserve
(minimum) price that stays hidden from bidders until bidding closes — while the
bids themselves and the current high bid are public. It combines a
**commit-reveal** scheme (`persistentCommit`) with a ledger **state machine**
(`RECEIVE → OPEN → CLOSED → REVEALED → PAID`), organizer/bidder access control derived from
a witness secret, and **unshielded token** flows: a NIGHT deposit that
incentivizes the organizer to finish, minting the auctioned NFT, and paying out
the winner and organizer at settlement.

The contract enforces the reserve. The high bidder can claim only after the
organizer reveals it, and only if their bid is at least that much. If the
reserve isn't met, or nobody bids, the reveal returns the deposit and the NFT to
the organizer, and the auction ends in `REVEALED`.

## Set up

Install dependencies (from the repo root — one lockfile for the whole workspace):

```bash
npm install
```

## Compile the contract

Write your contract in `contract/silent-auction.compact`, then:

```bash
npm run compile
```

## Run the in-memory tests

These check the reserve price rules in seconds, without Docker:

```bash
npm run test:sim
```

## Start the local Midnight network

Ensure the Docker engine is running, then:

```bash
npm run env:up
```

## Run the test suite

```bash
npm run wait:dust     # wait until the dev wallet has spendable DUST for fees
npm run test:local
```

Tear the network down when finished:

```bash
npm run env:down
```

This example is set up for a local devnet running via Docker.

To run it against **preprod** or **preview** instead, start a local proof server
(`npm run proof:up`), then from the repo root run `npm run wallets:new`, fund the
printed addresses at the faucet, and run `npm run test:preprod`. The wallet seeds
live in one repo-root `.env.<network>` that every example shares. A new
wallet's first sync skips the Ledger 8 DUST history, about 6 minutes on
preprod; later runs sync only the blocks since the last one.
