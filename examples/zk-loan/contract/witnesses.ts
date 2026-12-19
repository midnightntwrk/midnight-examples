// This file is part of example-zk-loan.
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

// TypeScript implementations of the contract's witnesses — the off-chain logic
// Compact cannot express. Each witness receives a WitnessContext and returns a
// tuple [nextPrivateState, returnValue]. Ported from
// midnightntwrk/example-zkloan (contract/src/witnesses.ts).
//
// Remember: witness output is UNTRUSTED from the circuit's point of view. The
// contract verifies the attestation signature over the profile, checks the
// Schnorr reduction arithmetic, and only ever uses the secret through hashes.
import { type Witnesses } from './managed/zk-loan/contract/index.js';
// SPIKE: the witness logic lives in MoonBit (contract/mbt/witnesses), compiled
// to an ES module with `npm run build:mbt`. This file keeps the TypeScript
// types and adapts the MoonBit functions to the generated Witnesses type.
import * as mbt from './mbt/_build/js/release/build/witnesses/witnesses.js';

// Mirrors the generated `Schnorr_SchnorrSignature`: a JubjubPoint is carried
// across the TS boundary as its affine coordinates `{ x, y }`.
export type SchnorrSignature = {
  announcement: { x: bigint; y: bigint };
  response: bigint;
};

// Every browser/CLI instance carries a single 32-byte user secret in private
// state. All identity in the contract — per-user loan identity AND the admin
// role — derives from this one secret via domain-separated hashes inside the ZK
// circuit. Whoever's `deriveAdminPublicKey(userSecretKey)` was pinned into
// `contractAdmin` at deploy time holds the admin role; everyone else fails the
// equality assertion inside the proof.
//
// The credit fields plus `attestationSignature`/`attestationProviderId` are
// what a registered provider signed off-chain: the attestation API for the
// devnet tests and the UI, src/test/utils/test-data.ts for the simulator
// tests. They never reach the ledger.
export type ZkLoanPrivateState = {
  creditScore: bigint;
  monthlyIncome: bigint;
  monthsAsCustomer: bigint;
  attestationSignature: SchnorrSignature;
  attestationProviderId: bigint;
  userSecretKey: Uint8Array;
};

// A private state holding only a user secret and an empty (unsigned) profile.
// Enough to deploy and to call admin circuits; `requestLoan` additionally needs
// a signed profile (see `createCustomSignedProfile` in the test utilities).
export const createZkLoanPrivateState = (userSecretKey: Uint8Array): ZkLoanPrivateState => ({
  creditScore: 0n,
  monthlyIncome: 0n,
  monthsAsCustomer: 0n,
  attestationSignature: { announcement: { x: 0n, y: 0n }, response: 0n },
  attestationProviderId: 0n,
  userSecretKey,
});

// The `Witnesses<ZkLoanPrivateState>` annotation is load-bearing: leaving it to
// inference collapses the private-state type parameter to `never` and breaks
// the deploy/call overloads.
//
// MoonBit returns tuples as { _0, _1 } objects, so the [nextPrivateState,
// value] tuples are built here. Its .d.ts types BigInt and structs as `any`,
// so this file is also where the real types are pinned.
export const witnesses: Witnesses<ZkLoanPrivateState> = {
  // Hands the circuit the private profile, the provider's signature over it,
  // and which provider signed. The circuit re-derives the message and verifies
  // the signature before trusting any of it.
  getAttestedScoringWitness: ({ privateState }) => [
    privateState,
    [
      mbt.creditProfile(
        privateState.creditScore,
        privateState.monthlyIncome,
        privateState.monthsAsCustomer,
      ) as { creditScore: bigint; monthlyIncome: bigint; monthsAsCustomer: bigint },
      privateState.attestationSignature,
      privateState.attestationProviderId,
    ],
  ],

  // Witness-assisted division: the circuit checks q * 2^248 + r == challengeHash
  // with q bounded, so a dishonest answer is rejected rather than trusted.
  getSchnorrReduction: ({ privateState }, challengeHash) => [
    privateState,
    [mbt.schnorrQuotient(challengeHash) as bigint, mbt.schnorrRemainder(challengeHash) as bigint],
  ],

  // The single source of caller identity. MoonBit aborts (a thrown JS error) on
  // a missing or wrong-length key, so a malformed private state fails loudly at
  // proof time rather than as an opaque circuit error.
  getUserSecret: ({ privateState }) => [
    privateState,
    mbt.checkUserSecret(privateState.userSecretKey ?? undefined),
  ],
};
