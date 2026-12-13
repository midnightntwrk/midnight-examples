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

// node --test scripts/ci-changes.test.mjs

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lockVersionOnly, plan } from './ci-changes.mjs';

const lock = (over = {}) => ({
  name: 'midnight-examples',
  lockfileVersion: 3,
  packages: {
    '': { name: 'midnight-examples', version: '0.1.0', workspaces: ['packages/*'] },
    'node_modules/mnkit': { resolved: 'packages/mnkit', link: true },
    'node_modules/ws': { version: '8.22.0', integrity: 'sha512-old' },
    'packages/mnkit': { version: '0.2.0-rc.4', bin: { mnkit: 'bin/mnkit.mjs' } },
    'packages/sim': { name: '@midnightntwrk/mnkit-sim', version: '0.2.0-rc.4', devDependencies: { vitest: '^5.1.2' } },
    ...over,
  },
});
const withEntry = (key, patch) => {
  const l = lock();
  l.packages[key] = { ...l.packages[key], ...patch };
  return l;
};

describe('lockVersionOnly', () => {
  it('accepts a change to workspace package versions only', () => {
    const after = lock();
    after.packages['packages/mnkit'].version = '0.2.0-rc.5';
    after.packages['packages/sim'].version = '0.2.0-rc.5';
    assert.equal(lockVersionOnly(lock(), after), true);
  });

  it('accepts identical lockfiles', () => {
    assert.equal(lockVersionOnly(lock(), lock()), true);
  });

  it('rejects a dependency version or integrity change', () => {
    assert.equal(lockVersionOnly(lock(), withEntry('node_modules/ws', { version: '8.23.0' })), false);
    assert.equal(lockVersionOnly(lock(), withEntry('node_modules/ws', { integrity: 'sha512-new' })), false);
  });

  it("rejects a change to a workspace's dependencies alongside its version", () => {
    const after = withEntry('packages/sim', { version: '0.2.0-rc.5', devDependencies: { vitest: '^5.2.0' } });
    assert.equal(lockVersionOnly(lock(), after), false);
  });

  it("rejects the root entry's version and anything nested deeper under packages/", () => {
    assert.equal(lockVersionOnly(lock(), withEntry('', { version: '0.2.0' })), false);
    const nested = lock({ 'packages/mnkit/node_modules/uuid': { version: '10.0.0' } });
    const bumped = lock({ 'packages/mnkit/node_modules/uuid': { version: '11.0.0' } });
    assert.equal(lockVersionOnly(nested, bumped), false);
  });

  it('rejects an added or removed package', () => {
    assert.equal(lockVersionOnly(lock(), lock({ 'node_modules/new-dep': { version: '1.0.0' } })), false);
  });
});

describe('plan', () => {
  const allTrue = () => true;

  it('runs only mnkit-e2e for a version-only lockfile change', () => {
    const files = ['CHANGELOG.md', 'package-lock.json', 'packages/mnkit/package.json', 'packages/sim/package.json'];
    assert.deepEqual(plan(files, { bumpOnly: allTrue }), { examples: [], ui: false, mnkit: true });
  });

  it('runs everything for a lockfile change that is not a bump', () => {
    const r = plan(['package-lock.json'], { bumpOnly: () => false });
    assert.equal(r.ui, true);
    assert.equal(r.mnkit, true);
    assert.ok(r.examples.includes('hello-world'));
  });

  it('runs everything when the lockfile is version-only but another shared file changed', () => {
    const r = plan(['package-lock.json', 'package.json'], { bumpOnly: allTrue });
    assert.ok(r.examples.includes('hello-world'));
  });

  it('never lets package.json or other shared files count as a bump', () => {
    for (const f of ['package.json', 'toolchain.json', '.github/workflows/ci.yaml']) {
      assert.ok(plan([f], { bumpOnly: allTrue }).examples.includes('hello-world'), f);
    }
  });

  it('treats --files (no bumpOnly) as fully changed', () => {
    assert.ok(plan(['package-lock.json']).examples.includes('hello-world'));
  });

  it('keeps the other path rules', () => {
    assert.deepEqual(plan(['CHANGELOG.md']), { examples: [], ui: false, mnkit: false });
    // voting has no generated UI; an example with one also selects ui.
    assert.deepEqual(plan(['examples/voting/src/index.ts']), { examples: ['voting'], ui: false, mnkit: false });
    assert.deepEqual(plan(['packages/mnkit/src/lib/ui.mjs']), { examples: [], ui: true, mnkit: true });
  });
});
