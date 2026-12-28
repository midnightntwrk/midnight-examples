// @if monorepo
// This file is part of example-__name__.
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

// @endif
// TypeScript implementations of the contract's witnesses — the off-chain logic
// Compact cannot express. Each witness receives a WitnessContext and returns a
// tuple [nextPrivateState, returnValue].
import { type Ledger, type Witnesses } from './managed/__name__/contract/index.js';
import { type WitnessContext } from '@midnightntwrk/midnight-js-protocol/v9/compact-runtime';

// The private state carried between witness calls. If your contract keeps no
// private state, leave this as the empty record.
export type __Name__PrivateState = Record<string, never>;

export const create__Name__PrivateState = (): __Name__PrivateState => ({});

// TODO: implement each witness declared in __name__.compact. After the first
// @if monorepo
// `npm run compile:fast`, `npm run new:example -- __name__ --derive` (repo root) writes
// @endif
// @if standalone
// `npm run compile:fast`, `npx mnkit derive` writes
// @endif
// a typed stub per witness into the region below; replace each stub's body.
// The property names, argument types, and return-tuple shape MUST match the
// generated `Witnesses` type in contract/managed/__name__/contract/index.d.ts.
// Compact type mappings: Field/Uint -> bigint, Bytes -> Uint8Array, a Compact
// tuple -> a TS array. Example:
//
//   myWitness: (
//     { privateState }: WitnessContext<Ledger, __Name__PrivateState>,
//     arg: bigint,
//   ): [__Name__PrivateState, bigint] => {
//     return [privateState, arg];
//   },
// @generated-stub begin witnesses sha=0
export const witnesses = {
};
// @generated-stub end witnesses

// `Ledger`, `Witnesses` and `WitnessContext` are imported for the types you
// will use when implementing witnesses above; remove any your witnesses don't need.
export type { Ledger, Witnesses, WitnessContext };
