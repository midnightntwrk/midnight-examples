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

// The devnet gate for one example: compile → env:up → wait:dust → test:local,
// then env:down. Every example's `validate` script runs this from its own
// directory:
//
//   npm run validate -- [--keep-net] [--reuse-net] [--files <a,b>] [--report <file>]
//
// A thin wrapper over mnkit's validate command
// (packages/mnkit/src/commands/validate.mjs), which documents the flags. It
// exits with the status of the first step that failed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../packages/mnkit/src/commands/validate.mjs';
import { checkCompactVersion, preflight } from '../packages/mnkit/src/lib/preflight.mjs';
import { exitOnError, fail } from '../packages/mnkit/src/lib/template.mjs';
import { examplesToolchain } from './lib/examples-toolchain.mjs';

exitOnError();

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE_DIR = process.cwd();
const USAGE = 'Usage: npm run validate -- [--keep-net] [--reuse-net] [--files <a,b>] [--report <file>]';

const args = process.argv.slice(2);
let keepNet = false;
let reuseNet = false;
let testFiles = [];
let reportPath = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--keep-net') keepNet = true;
  else if (args[i] === '--reuse-net') reuseNet = true;
  else if (args[i] === '--files' && args[i + 1] && !args[i + 1].startsWith('--')) testFiles = args[++i].split(',').filter(Boolean);
  else if (args[i] === '--report' && args[i + 1] && !args[i + 1].startsWith('--')) reportPath = path.resolve(args[++i]);
  else fail(`unknown or incomplete argument: ${args[i]}. ${USAGE}`);
}

if (!fs.existsSync(path.join(EXAMPLE_DIR, 'compose.yml'))) {
  fail('run this from an example directory (one with a compose.yml), via `npm run validate`.');
}
preflight(REPO_ROOT, { docker: true });
// The examples' compiler, not mnkit's (toolchain.json `examples`).
const { compact } = examplesToolchain(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'toolchain.json'), 'utf8')));
const compilerProblem = checkCompactVersion(compact.compiler, { asDefault: true });
if (compilerProblem) fail(`preflight: ${compilerProblem}`);

process.exitCode = await validate({ dir: EXAMPLE_DIR, keepNet, reuseNet, testFiles, reportPath });
