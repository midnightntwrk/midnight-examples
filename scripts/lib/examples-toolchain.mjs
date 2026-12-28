// This file is part of mn-examples.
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

// The examples' pins. toolchain.json's `examples` section holds what the
// examples and their UIs pin differently from mnkit (the top level) while they
// are a Compact and Midnight.js version ahead of it. When mnkit catches up, the
// section and this file go.

import { pinFor } from '../../packages/mnkit/src/lib/toolchain.mjs';

/** The package compactc 0.38 emits imports of, in place of @midnight-ntwrk/compact-runtime. */
export const EXAMPLES_RUNTIME = '@midnightntwrk/compact-runtime-v1';

/** toolchain.json as the examples see it: the `examples` section over the top level. */
export const examplesToolchain = (tc) => ({
  ...tc,
  compact: { ...tc.compact, ...tc.examples?.compact },
  npm: { ...tc.npm, ...tc.examples?.npm },
});

/**
 * pinFor for an example or its UI: null if the examples don't pin `pkg`. The
 * old runtime name is one they don't: no contract compiled by 0.38 imports it.
 */
export function examplePinFor(tc, pkg, opts = {}) {
  const ex = examplesToolchain(tc);
  if (pkg === '@midnight-ntwrk/compact-runtime') return null;
  if (pkg === EXAMPLES_RUNTIME) {
    const pin = ex.npm['compact-runtime-v1'] ?? null;
    return pin && opts.peer ? `~${pin}` : pin;
  }
  return pinFor(ex, pkg, opts);
}

/**
 * Where a UI template file (templateRel) has to read differently on the examples'
 * Midnight.js. The template is written for mnkit's.
 *
 * Midnight.js 7: dappConnectorProofProvider takes a cost model per ledger era.
 */
const EXAMPLE_EDITS = {
  'src/midnight/providers.ts': [['    CostModel.initialCostModel(),\n', '    { v9: CostModel.initialCostModel() },\n']],
  'AGENTS.md': [
    ['with Midnight.js 5, not yet with 6;', 'with Midnight.js 5, not yet with 6 or 7;'],
    ['dappConnectorProofProvider(api, zk, CostModel.initialCostModel())', 'dappConnectorProofProvider(api, zk, { v9: CostModel.initialCostModel() })'],
  ],
};

/**
 * A rendered UI template file as an example needs it: package.json's Midnight
 * packages and the versions AGENTS.md quotes at the examples' pins, plus
 * EXAMPLE_EDITS. Throws if an edit no longer matches the template exactly once.
 */
export function forExamples(tc, templateRel, content) {
  let out = content;
  if (templateRel === 'package.json') {
    out = out.replace(/"(@midnight-?ntwrk\/[^"]+)": "([^"]+)"/g, (m, pkg) => {
      const pin = examplePinFor(tc, pkg);
      return pin ? `"${pkg}": "${pin}"` : m;
    });
  }
  if (templateRel === 'AGENTS.md') {
    const version = examplesToolchain(tc).npm['midnight-js'];
    out = out.replace(/(`midnight-js-\*` `?)\d+\.\d+\.\d+/g, `$1${version}`);
  }
  for (const [from, to] of EXAMPLE_EDITS[templateRel] ?? []) {
    if (out.split(from).length !== 2) {
      throw new Error(`scripts/lib/examples-toolchain.mjs: the UI template's ${templateRel} no longer has exactly one ${JSON.stringify(from)}`);
    }
    out = out.replace(from, () => to);
  }
  return out;
}
