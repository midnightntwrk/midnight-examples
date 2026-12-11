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

// node --test scripts/docs-matrix.test.mjs
// The fixtures are midnight-docs' compatibility matrix as of 2026-12-11 (the
// .mdx trimmed to its three tables), when it matched the toolchain below.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { syncMatrix } from './docs-matrix.mjs';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'docs-matrix');
const json = fs.readFileSync(path.join(FIXTURES, 'support-matrix.json'), 'utf8');
const mdx = fs.readFileSync(path.join(FIXTURES, 'support-matrix.mdx'), 'utf8');

const TOOLCHAIN = {
  compact: { compiler: '0.37.0', language: '0.29', cli: '0.5.3' },
  npm: {
    'midnight-js': '6.0.0',
    'testkit-js': '6.0.0',
    'compact-runtime': '0.22.0',
    'wallet-sdk': '2.0.1',
    'dapp-connector-api': '4.1.0',
  },
  images: {
    'midnightntwrk/proof-server': '9.0.2',
    'midnightntwrk/indexer-standalone': '4.4.101',
    'midnightntwrk/midnight-node': '2.1.101',
  },
  overrides: { '@midnightntwrk/onchain-runtime-v4': '4.0.2' },
};
const bump = (edit) => {
  const tc = structuredClone(TOOLCHAIN);
  edit(tc);
  return tc;
};
const component = (text, name) => JSON.parse(text).components.find((c) => c.component === name);
const rows = (text, name) => text.split('\n').filter((l) => l.split('|')[2]?.trim() === name);
const NETWORKS = ['preview', 'preprod', 'mainnet'];

describe('syncMatrix', () => {
  it('changes nothing when the matrix already matches', () => {
    const r = syncMatrix({ toolchain: TOOLCHAIN, json, mdx });
    assert.equal(r.changed, false);
    assert.equal(r.json, json);
    assert.equal(r.mdx, mdx);
    assert.deepEqual(r.changes, []);
    assert.match(r.summary, /^No changes/);
  });

  it('moves a client pin in every network of both files, keeping the layout', () => {
    const r = syncMatrix({ toolchain: bump((tc) => { tc.npm['midnight-js'] = '6.0.1'; }), json, mdx });
    assert.equal(r.changed, true);
    for (const net of NETWORKS) {
      const v = component(r.json, 'Midnight.js').versions[net];
      assert.equal(v.version, '6.0.1');
      assert.equal(v.tag, 'v6.0.1');
    }
    const before = rows(mdx, 'Midnight.js');
    const after = rows(r.mdx, 'Midnight.js');
    assert.equal(after.length, 3);
    after.forEach((row, i) => {
      assert.equal(row.split('|')[3], ' 6.0.1     ');
      assert.equal(row.length, before[i].length);
    });
    // Exactly the three json lines and three table rows changed.
    const diff = (a, b) => a.split('\n').filter((l, i) => l !== b.split('\n')[i]).length;
    assert.equal(diff(json, r.json), 3);
    assert.equal(diff(mdx, r.mdx), 3);
    assert.match(r.summary, /- Midnight\.js: `6\.0\.0` → `6\.0\.1` \(Preview, Preprod, Mainnet\)/);
  });

  it('derives tags and container tags, and rewrites the language version', () => {
    const tc = bump((t) => {
      t.compact.compiler = '0.38.0';
      t.compact.language = '0.30';
      t.compact.cli = '0.6.0';
      t.npm['wallet-sdk'] = '2.1.0';
      t.images['midnightntwrk/proof-server'] = '9.1.0';
    });
    const r = syncMatrix({ toolchain: tc, json, mdx });
    for (const net of NETWORKS) {
      const toolchain = component(r.json, 'Compact toolchain').versions[net];
      assert.equal(toolchain.tag, 'compactc-v0.38.0');
      assert.match(toolchain.notes, /Language version 0\.30\.0$/);
      assert.equal(component(r.json, 'Compact devtools').versions[net].tag, 'compact-v0.6.0');
      assert.equal(component(r.json, 'Wallet SDK').versions[net].tag, '@midnightntwrk/wallet-sdk@2.1.0');
      const proof = component(r.json, 'Proof server').versions[net];
      assert.deepEqual([proof.tag, proof.containerTag], ['proof-server-9.1.0', '9.1.0']);
    }
    for (const row of rows(r.mdx, 'Compact toolchain (`compact compile`)')) {
      assert.match(row, /\| 0\.38\.0 +\| .*Language version 0\.30\.0/);
    }
    assert.equal(rows(r.mdx, 'Proof server').length, 3);
    assert.deepEqual(r.warnings, []);
  });

  it('keeps the Compact runtime tag null', () => {
    const r = syncMatrix({ toolchain: bump((t) => { t.npm['compact-runtime'] = '0.22.1'; }), json, mdx });
    for (const net of NETWORKS) {
      assert.deepEqual(component(r.json, 'Compact runtime').versions[net].tag, null);
    }
  });

  it('flags the on-chain runtime tag for a manual fix and follows a new major', () => {
    const tc = bump((t) => {
      delete t.overrides['@midnightntwrk/onchain-runtime-v4'];
      t.overrides['@midnightntwrk/onchain-runtime-v5'] = '5.0.0';
    });
    const r = syncMatrix({ toolchain: tc, json, mdx });
    for (const net of NETWORKS) {
      const v = component(r.json, 'On-chain runtime').versions[net];
      assert.equal(v.version, '5.0.0');
      assert.equal(v.tag, 'ledger-9.1.0.2');
      assert.equal(v.npmPackage, '@midnightntwrk/onchain-runtime-v5');
      assert.equal(v.notes, 'On-chain runtime support (v5)');
    }
    for (const row of rows(r.mdx, 'On-chain runtime')) assert.match(row, /\(v5\)\. npm: `@midnightntwrk\/onchain-runtime-v5`/);
    assert.equal(r.warnings.length, 1);
    assert.match(r.summary, /Needs a manual fix:[\s\S]*ledger-9\.1\.0\.2/);
  });

  it('never writes Node or Indexer, and reports where they differ', () => {
    const tc = bump((t) => {
      t.images['midnightntwrk/midnight-node'] = '9.9.9';
      t.images['midnightntwrk/indexer-standalone'] = '9.9.9';
    });
    const r = syncMatrix({ toolchain: tc, json, mdx });
    assert.equal(r.changed, false);
    assert.match(r.summary, /Not synced[\s\S]*Node \(Midnight\): the examples' local devnet runs `9\.9\.9`/);
    assert.match(r.summary, /Midnight Indexer: the examples' local devnet runs `9\.9\.9`/);
  });

  it('fails when a table row is missing', () => {
    const broken = mdx.replace(/^\|[^\n]*\| testkit-js[^\n]*\n/m, '');
    assert.throws(() => syncMatrix({ toolchain: TOOLCHAIN, json, mdx: broken }), /Preview support matrix table has no "testkit-js" row/);
  });

  it('fails when a section is missing', () => {
    const broken = mdx.replace('## Mainnet support matrix', '## Mainnet');
    assert.throws(() => syncMatrix({ toolchain: TOOLCHAIN, json, mdx: broken }), /no "## Mainnet support matrix" section/);
  });

  it('fails when a json component is missing', () => {
    const broken = json.replace('"component": "Proof server"', '"component": "Prover"');
    assert.throws(() => syncMatrix({ toolchain: TOOLCHAIN, json: broken, mdx }), /no component "Proof server"/);
  });

  it('fails when a toolchain pin is missing', () => {
    assert.throws(() => syncMatrix({ toolchain: bump((t) => { delete t.npm['testkit-js']; }), json, mdx }), /npm\["testkit-js"\]/);
  });
});
