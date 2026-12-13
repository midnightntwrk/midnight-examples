#!/usr/bin/env node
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

// Writes toolchain.json's client pins into a midnight-docs checkout's
// compatibility matrix (docs/relnotes/support-matrix.json and .mdx). The
// sync-docs-matrix workflow runs it on every toolchain.json change on main and
// opens a docs PR with the result. See docs/compatibility-matrix.md.
//
//   node scripts/sync-docs-matrix.mjs --docs <midnight-docs checkout> [--check] [--toolchain <file>]
//
// --check writes nothing and exits 1 if the matrix differs from toolchain.json.
// Prints a markdown summary. Under GitHub Actions it also sets the `changed`
// and `summary` step outputs.
// Zero dependencies: Node built-ins only.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { syncMatrix } from './docs-matrix.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { values: opts } = parseArgs({
  options: {
    docs: { type: 'string' },
    toolchain: { type: 'string', default: path.join(REPO_ROOT, 'toolchain.json') },
    check: { type: 'boolean', default: false },
  },
});
if (!opts.docs) {
  console.error('usage: node scripts/sync-docs-matrix.mjs --docs <midnight-docs checkout> [--check] [--toolchain <file>]');
  process.exit(2);
}

const jsonPath = path.join(opts.docs, 'docs', 'relnotes', 'support-matrix.json');
const mdxPath = path.join(opts.docs, 'docs', 'relnotes', 'support-matrix.mdx');

let result;
try {
  result = syncMatrix({
    toolchain: JSON.parse(fs.readFileSync(opts.toolchain, 'utf8')),
    json: fs.readFileSync(jsonPath, 'utf8'),
    mdx: fs.readFileSync(mdxPath, 'utf8'),
  });
} catch (err) {
  console.error(`sync-docs-matrix: ${err.message}`);
  process.exit(1);
}

console.log(result.summary);

if (!opts.check && result.changed) {
  fs.writeFileSync(jsonPath, result.json);
  fs.writeFileSync(mdxPath, result.mdx);
}

if (process.env.GITHUB_OUTPUT) {
  const eof = `EOF_${crypto.randomBytes(8).toString('hex')}`;
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `changed=${result.changed}\nsummary<<${eof}\n${result.summary}\n${eof}\n`,
  );
}

if (opts.check && result.changed) process.exit(1);
