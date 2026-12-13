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

// Rewrites midnight-docs' compatibility matrix from toolchain.json: the
// client-side rows of docs/relnotes/support-matrix.json (the docs' source of
// truth) and the matching rows of the three tables in support-matrix.mdx. Used
// by scripts/sync-docs-matrix.mjs and the sync-docs-matrix workflow. See
// docs/compatibility-matrix.md.
//
// Only the rows in PINS are written, in every network column. Node and Indexer
// are what each network runs, not client pins (this repo pins local-devnet
// images), so they are reported, never written. Rows toolchain.json has no pin
// for (Compact JS, Platform JS) are left alone.
//
// Both files are edited as text, one line at a time, so the docs' hand-aligned
// layout survives and the diff shows only the values that moved. Anything the
// edit expects but can't find throws: a restructured docs page must fail the
// sync, not half-update it.
// Zero dependencies: Node built-ins only.

/** `0.29` → `0.29.0`: the docs write the language version with three parts. */
const threePart = (v) => (v.split('.').length === 2 ? `${v}.0` : v);

const ONCHAIN_KEY = /^@midnightntwrk\/onchain-runtime-v(\d+)$/;

/**
 * The matrix rows toolchain.json pins. `component` is the json `component`
 * value, `mdx` the Component cell in the .mdx tables. `tag` derives the release
 * tag from the version; undefined leaves the tag alone. `rewrites` are
 * [regex, replacement, label] applied to the row's line in both files.
 */
export function clientPins(tc) {
  const need = (value, where) => {
    if (typeof value !== 'string' || !value) throw new Error(`toolchain.json has no ${where}`);
    return value;
  };
  const language = threePart(need(tc.compact?.language, 'compact.language'));
  const onchainKey = Object.keys(tc.overrides ?? {}).find((k) => ONCHAIN_KEY.test(k));
  if (!onchainKey) throw new Error('toolchain.json overrides has no @midnightntwrk/onchain-runtime-v* pin');
  const onchainMajor = onchainKey.match(ONCHAIN_KEY)[1];
  const npm = (name) => need(tc.npm?.[name], `npm["${name}"]`);

  return [
    { component: 'Compact devtools', mdx: 'Compact devtools (`compact`)',
      version: need(tc.compact?.cli, 'compact.cli'), tag: (v) => `compact-v${v}` },
    { component: 'Compact toolchain', mdx: 'Compact toolchain (`compact compile`)',
      version: need(tc.compact?.compiler, 'compact.compiler'), tag: (v) => `compactc-v${v}`,
      rewrites: [[/Language version \d+\.\d+(?:\.\d+)?/g, `Language version ${language}`, 'language version']] },
    { component: 'Compact runtime', mdx: 'Compact runtime', version: npm('compact-runtime') },
    { component: 'On-chain runtime', mdx: 'On-chain runtime',
      version: need(tc.overrides[onchainKey], `overrides["${onchainKey}"]`),
      // The tag is the ledger release (ledger-9.1.0.2), which the version doesn't name.
      manualTag: true,
      rewrites: [
        [/onchain-runtime-v\d+/g, `onchain-runtime-v${onchainMajor}`, 'npm package'],
        [/\(v\d+\)/g, `(v${onchainMajor})`, 'major version'],
      ] },
    { component: 'Wallet SDK', mdx: 'Wallet SDK',
      version: npm('wallet-sdk'), tag: (v) => `@midnightntwrk/wallet-sdk@${v}` },
    { component: 'Midnight.js', mdx: 'Midnight.js', version: npm('midnight-js'), tag: (v) => `v${v}` },
    { component: 'testkit-js', mdx: 'testkit-js', version: npm('testkit-js'), tag: (v) => `v${v}` },
    { component: 'DApp Connector API', mdx: 'DApp Connector API',
      version: npm('dapp-connector-api'), tag: (v) => `v${v}` },
    { component: 'Proof server', mdx: 'Proof server',
      version: need(tc.images?.['midnightntwrk/proof-server'], 'images["midnightntwrk/proof-server"]'),
      tag: (v) => `proof-server-${v}`, containerTag: true },
  ];
}

/** Network-run rows: reported in the summary, never written. */
export function networkPins(tc) {
  return [
    { component: 'Node (Midnight)', version: tc.images?.['midnightntwrk/midnight-node'] },
    { component: 'Midnight Indexer', version: tc.images?.['midnightntwrk/indexer-standalone'] },
  ];
}

// Literal regexes per field (no `new RegExp` on interpolated text).
const FIELD_RE = {
  version: /("version":\s*)(null|"[^"]*")/,
  tag: /("tag":\s*)(null|"[^"]*")/,
  containerTag: /("containerTag":\s*)(null|"[^"]*")/,
};

const setField = (line, field, value) => {
  const re = FIELD_RE[field];
  if (!re) throw new Error(`unknown field "${field}"`);
  if (!re.test(line)) throw new Error(`no "${field}" in: ${line.trim()}`);
  return line.replace(re, (_, pre) => `${pre}${JSON.stringify(value)}`);
};

const applyRewrites = (text, rewrites = []) =>
  rewrites.reduce((t, [re, to]) => t.replace(re, to), text);

/** Each rewrite's first match in `text`, by label, for reporting. */
const firstMatch = (re, text) => {
  re.lastIndex = 0;
  const m = re.exec(text);
  re.lastIndex = 0;
  return m?.[0];
};

const rewriteMatches = (text, rewrites = []) =>
  Object.fromEntries(rewrites.map(([re, , label]) => [label, firstMatch(re, text)]));

// A network's entry on one line: `"preview": { ... },`. Group 1 is the network.
const NETWORK_LINE = /^\s*"([^"]+)":\s*\{.*\},?\s*$/;

/**
 * Rewrites support-matrix.json's pinned rows in every network.
 * Returns { text, networks, changes }.
 */
export function updateMatrixJson(text, pins) {
  const before = JSON.parse(text);
  const networks = before.networks;
  if (!Array.isArray(networks) || networks.length === 0) throw new Error('support-matrix.json has no networks list');
  const lines = text.split('\n');
  const changes = [];
  const noteChanges = [];

  for (const pin of pins) {
    const start = lines.findIndex((l) => l.includes(`"component": ${JSON.stringify(pin.component)}`));
    if (start < 0) throw new Error(`support-matrix.json has no component "${pin.component}"`);
    let end = lines.findIndex((l, i) => i > start && l.includes('"component":'));
    if (end < 0) end = lines.length;
    for (const net of networks) {
      const i = lines.findIndex((l, j) => j > start && j < end && NETWORK_LINE.exec(l)?.[1] === net);
      if (i < 0) throw new Error(`support-matrix.json: "${pin.component}" has no one-line "${net}" entry`);
      let line = setField(lines[i], 'version', pin.version);
      if (pin.tag) line = setField(line, 'tag', pin.tag(pin.version));
      if (pin.containerTag) line = setField(line, 'containerTag', pin.version);
      line = applyRewrites(line, pin.rewrites);
      const from = rewriteMatches(lines[i], pin.rewrites);
      const to = rewriteMatches(line, pin.rewrites);
      for (const label of Object.keys(from)) {
        if (from[label] !== to[label]) {
          noteChanges.push({ file: 'json', component: pin.component, network: net, field: label, from: from[label], to: to[label] });
        }
      }
      lines[i] = line;
    }
  }

  const out = lines.join('\n');
  const after = JSON.parse(out);
  const entry = (doc, pin) => doc.components.find((c) => c.component === pin.component);
  for (const pin of pins) {
    for (const net of networks) {
      const was = entry(before, pin).versions[net];
      const now = entry(after, pin).versions[net];
      // Round-trip check: the text edit landed where JSON says it should.
      if (now.version !== pin.version) throw new Error(`support-matrix.json: "${pin.component}" ${net} version is ${now.version} after the edit, wanted ${pin.version}`);
      if (pin.tag && now.tag !== pin.tag(pin.version)) throw new Error(`support-matrix.json: "${pin.component}" ${net} tag did not update`);
      // A tag that moves with its version isn't worth a line of its own.
      const fields = was.version === now.version ? ['tag', 'containerTag'] : ['version'];
      for (const field of fields) {
        if (was[field] !== now[field]) {
          changes.push({ file: 'json', component: pin.component, network: net, field, from: was[field], to: now[field] });
        }
      }
    }
  }
  return { text: out, networks, changes: [...changes, ...noteChanges] };
}

const capitalize = (s) => s[0].toUpperCase() + s.slice(1);
// Split a table row on unescaped pipes: ['', area, component, version, notes…, ''].
const cellsOf = (line) => line.split(/(?<!\\)\|/);

/**
 * Rewrites the pinned rows of each `## <Network> support matrix` table in
 * support-matrix.mdx. Returns { text, changes }.
 */
export function updateMatrixMdx(text, pins, networks) {
  const lines = text.split('\n');
  const changes = [];

  for (const net of networks) {
    const heading = `## ${capitalize(net)} support matrix`;
    const start = lines.findIndex((l) => l.trim() === heading);
    if (start < 0) throw new Error(`support-matrix.mdx has no "${heading}" section`);
    let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
    if (end < 0) end = lines.length;

    for (const pin of pins) {
      const i = lines.findIndex((l, j) => j > start && j < end && l.startsWith('|') && cellsOf(l)[2]?.trim() === pin.mdx);
      if (i < 0) throw new Error(`support-matrix.mdx: the ${heading} table has no "${pin.mdx}" row`);
      const cells = cellsOf(lines[i]);
      const old = cells[3];
      const was = old.trim();
      cells[3] = ` ${pin.version}`.padEnd(old.length) + (pin.version.length + 2 > old.length ? ' ' : '');
      if (was !== pin.version) {
        changes.push({ file: 'mdx', component: pin.component, network: net, field: 'version', from: was, to: pin.version });
      }
      const notes = cells.slice(4).join('|');
      const newNotes = applyRewrites(notes, pin.rewrites);
      if (newNotes !== notes) {
        const from = rewriteMatches(notes, pin.rewrites);
        const to = rewriteMatches(newNotes, pin.rewrites);
        for (const label of Object.keys(from)) {
          if (from[label] !== to[label]) {
            changes.push({ file: 'mdx', component: pin.component, network: net, field: label, from: from[label], to: to[label] });
          }
        }
      }
      lines[i] = [...cells.slice(0, 4), newNotes].join('|');
    }
  }
  return { text: lines.join('\n'), changes };
}

/**
 * The whole sync: returns the new file texts, every change, and a markdown
 * summary for the docs PR body.
 */
export function syncMatrix({ toolchain, json, mdx }) {
  const pins = clientPins(toolchain);
  const j = updateMatrixJson(json, pins);
  const m = updateMatrixMdx(mdx, pins, j.networks);
  const changes = [...j.changes, ...m.changes];
  const warnings = [];

  const doc = JSON.parse(j.text);
  const onchain = pins.find((p) => p.manualTag);
  const onchainEntry = doc.components.find((c) => c.component === onchain.component);
  if (changes.some((c) => c.component === onchain.component && c.field === 'version')) {
    const tags = [...new Set(j.networks.map((n) => onchainEntry.versions[n].tag))].join(', ');
    warnings.push(`On-chain runtime moved to \`${onchain.version}\`, but its tag (\`${tags}\`) names the ledger release that ships it, which toolchain.json doesn't record. Set the tag in support-matrix.json by hand.`);
  }

  const notSynced = [];
  for (const pin of networkPins(toolchain)) {
    const entry = doc.components.find((c) => c.component === pin.component);
    if (!entry || !pin.version) continue;
    const listed = j.networks.map((n) => `${capitalize(n)} \`${entry.versions[n]?.version}\``);
    if (j.networks.some((n) => entry.versions[n]?.version !== pin.version)) {
      notSynced.push(`${pin.component}: the examples' local devnet runs \`${pin.version}\`; the matrix lists ${listed.join(', ')}.`);
    }
  }

  return {
    json: j.text,
    mdx: m.text,
    changed: j.text !== json || m.text !== mdx,
    changes,
    warnings,
    summary: summarize(changes, warnings, notSynced, j.networks),
  };
}

function summarize(changes, warnings, notSynced, networks) {
  const groups = new Map();
  for (const c of changes) {
    const key = JSON.stringify([c.component, c.field, c.from, c.to]);
    const g = groups.get(key) ?? { ...c, networks: new Set(), files: new Set() };
    g.networks.add(c.network);
    g.files.add(c.file);
    groups.set(key, g);
  }
  const code = (v) => (v == null ? '(none)' : `\`${v}\``);
  const out = [];
  if (groups.size === 0) {
    out.push('No changes: the matrix already matches toolchain.json.');
  } else {
    out.push('Changes:', '');
    for (const g of groups.values()) {
      const nets = networks.filter((n) => g.networks.has(n)).map(capitalize).join(', ');
      const files = g.files.size === 2 ? '' : `, ${[...g.files].map((f) => `support-matrix.${f}`).join('')} only`;
      const field = g.field === 'version' ? '' : ` ${g.field}`;
      out.push(`- ${g.component}${field}: ${code(g.from)} → ${code(g.to)} (${nets}${files})`);
    }
  }
  if (warnings.length) out.push('', 'Needs a manual fix:', '', ...warnings.map((w) => `- ${w}`));
  if (notSynced.length) {
    out.push('', 'Not synced, because each network runs its own (shown for reference):', '', ...notSynced.map((s) => `- ${s}`));
  }
  return out.join('\n');
}
