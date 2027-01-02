#!/usr/bin/env bash
# This file is part of mn-examples.
# Copyright (C) Midnight Foundation
# SPDX-License-Identifier: Apache-2.0
# Licensed under the Apache License, Version 2.0 (the "License");
# You may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
# https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# mnkit end to end, as a user gets it, before anything is on npm:
#
#   scripts/mnkit-e2e.sh [--devnet] [--fresh-compact] [--from-registry <version>]
#                        [--upgrade-from <git-ref|version>] [fixture ...]
#
# Packs mnkit and the three runtime packages with `npm pack`, then for each
# fixture under packages/mnkit/test/fixtures (default: hello-world and
# private-tip-jar, the ones with completed tests; see its README) runs the
# packed CLI in a directory outside the repo. First, unless --upgrade-from is
# given, a bare project (init, nothing edited: its contract has no circuits)
# goes through compile:fast, derive, typecheck and test:sim, then gets a second
# contract without circuits and typechecks again. Then each fixture:
#
#   mnkit init → copy the fixture's contracts in → compile:fast → derive twice
#   (the second run must change nothing) → copy the fixture's completed files
#   (overlay/) in → typecheck → test:sim → compile (with proving keys) → add ui
#   → the UI's typecheck, test:unit and build → with --devnet, validate
#   (compile, local network, DUST, test:local), then `mnkit deploy` of every
#   contract (the others first, then the fixture's own) on the same network,
#   checked in deployments/local.json
#
# MNKIT_LOCAL_PACKAGES points init at the tarballs. --from-registry <version>
# skips the packing and runs `npx mnkit@<version>` from whatever registry npm
# is configured for: npm itself after a release (the release workflow's smoke
# test), or a local one (scripts/mnkit-rehearsal.sh).
#
# --upgrade-from <git-ref|version> is the upgrade test: each fixture is
# scaffolded, derived and overlaid with an older mnkit, then moved to the
# packed one with `mnkit upgrade`, which must leave nothing to merge
# (.mnkit-new) and a clean `upgrade --check`; the rest of the run is as usual.
# A git ref is packed from a worktree of this repo at that ref; anything else
# is a version from the registry (`npx mnkit@<version>`).
#
# --fresh-compact runs the first compile as on a machine without Compact:
# HOME is a new directory and PATH has no `compact`, so `mnkit compile` has to
# download the pinned Compact CLI and install the pinned compiler itself. The
# later steps use the machine's own compact again.
#
# The work dir must be
# outside the repo: Node resolves packages by walking up, so a project inside
# the repo would pick up the monorepo's node_modules and hide missing deps.
# Set MNKIT_E2E_DIR to choose it (default: a new temp dir), e.g. CI's
# $RUNNER_TEMP.

set -euo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
FIXTURES="$REPO/packages/mnkit/test/fixtures"
USAGE="Usage: scripts/mnkit-e2e.sh [--devnet] [--fresh-compact] [--from-registry <version>] [--upgrade-from <git-ref|version>] [fixture ...]"
DEVNET=0
FRESH_COMPACT=0
FROM_REGISTRY=
UPGRADE_FROM=
SELECTED=()
while [ $# -gt 0 ]; do
  case "$1" in
    --devnet) DEVNET=1 ;;
    --fresh-compact) FRESH_COMPACT=1 ;;
    --from-registry)
      [ $# -ge 2 ] || { echo "✖ --from-registry needs a version. $USAGE" >&2; exit 1; }
      FROM_REGISTRY=$2
      shift
      ;;
    --upgrade-from)
      [ $# -ge 2 ] || { echo "✖ --upgrade-from needs a git ref or a version. $USAGE" >&2; exit 1; }
      UPGRADE_FROM=$2
      shift
      ;;
    -*) echo "✖ unknown option $1. $USAGE" >&2; exit 1 ;;
    *) SELECTED+=("$1") ;;
  esac
  shift
done
if [ ${#SELECTED[@]} -eq 0 ]; then SELECTED=(hello-world private-tip-jar); fi
if [ -n "$FROM_REGISTRY" ] && [ -n "$UPGRADE_FROM" ]; then
  echo "✖ --from-registry and --upgrade-from don't combine: the upgrade test upgrades to the packed mnkit. $USAGE" >&2
  exit 1
fi

# Run on the Node in .nvmrc, as CI and most users do: its bundled npm is the
# one `mnkit init` runs, and npm majors resolve peer dependencies differently
# (vitest 4's optional peers crash npm 10 but not npm 11). MNKIT_E2E_ANY_NODE=1
# skips the check.
WANT_NODE=$(tr -d '[:space:]v' < "$REPO/.nvmrc")
HAVE_NODE=$(node -p 'process.versions.node.split(".")[0]')
if [ "$HAVE_NODE" != "$WANT_NODE" ] && [ "${MNKIT_E2E_ANY_NODE:-}" != 1 ]; then
  echo "✖ Node $HAVE_NODE is on PATH but .nvmrc says $WANT_NODE (npm $(npm --version)). Switch Node (nvm use), or set MNKIT_E2E_ANY_NODE=1." >&2
  exit 1
fi

WORK=${MNKIT_E2E_DIR:-$(mktemp -d -t mnkit-e2e-XXXXXX)}
WORK=$(mkdir -p "$WORK" && cd "$WORK" && pwd)
case "$WORK/" in
  "$REPO"/*) echo "✖ MNKIT_E2E_DIR ($WORK) is inside the repo; use a directory outside it." >&2; exit 1 ;;
esac

if [ -n "$FROM_REGISTRY" ]; then
  echo "▶ mnkit@$FROM_REGISTRY from $(npm config get registry)"
  init_mnkit() { npx --yes "mnkit@$FROM_REGISTRY" init "$@"; }
else
  VERSION=$(node -p "require('$REPO/packages/mnkit/package.json').version")
  PKGS="$WORK/pkgs"
  rm -rf "$PKGS" && mkdir -p "$PKGS"
  echo "▶ npm pack (mnkit $VERSION and the runtime packages) into $PKGS"
  for p in mnkit fast-sync sim coins; do
    (cd "$REPO/packages/$p" && npm pack --silent --pack-destination "$PKGS" >/dev/null)
  done
  ls "$PKGS"
  init_mnkit() { MNKIT_LOCAL_PACKAGES="$PKGS" npx --yes --package="$PKGS/mnkit-$VERSION.tgz" mnkit init "$@"; }
  # The packed mnkit, run in a project whose own (older) mnkit is installed.
  new_mnkit() { MNKIT_LOCAL_PACKAGES="$PKGS" npx --yes --package="$PKGS/mnkit-$VERSION.tgz" mnkit "$@"; }
fi

# What the EXIT trap undoes: the old mnkit's worktree, and a local network a
# failed step left up (validate --keep-net, or a deploy), whose service logs
# it saves to <project>/logs/compose.log first.
OLD_SRC=
NET_UP=
cleanup() {
  local status=$?
  if [ -n "$NET_UP" ]; then
    echo "▶ saving the service logs to $NET_UP/logs/compose.log, then npm run env:down" >&2
    mkdir -p "$NET_UP/logs"
    (cd "$NET_UP" && docker compose logs --no-color --timestamps > logs/compose.log 2>&1; npm run env:down) || true
  fi
  if [ -n "$OLD_SRC" ]; then git -C "$REPO" worktree remove --force "$OLD_SRC" 2> /dev/null || true; fi
  exit "$status"
}
trap cleanup EXIT

if [ -n "$UPGRADE_FROM" ]; then
  if git -C "$REPO" rev-parse --verify --quiet "$UPGRADE_FROM^{commit}" > /dev/null; then
    OLD_SRC="$WORK/old-src"
    OLD_PKGS="$WORK/old-pkgs"
    echo "▶ packing mnkit at $UPGRADE_FROM (a worktree in $OLD_SRC) into $OLD_PKGS"
    git -C "$REPO" worktree remove --force "$OLD_SRC" 2> /dev/null || rm -rf "$OLD_SRC"
    git -C "$REPO" worktree add --detach "$OLD_SRC" "$UPGRADE_FROM" > /dev/null
    [ -f "$OLD_SRC/package-lock.json" ] || { echo "✖ $UPGRADE_FROM has no package-lock.json (a commit from before the move to npm); upgrade from 0.2.0 or later" >&2; exit 1; }
    (cd "$OLD_SRC" && npx --yes "npm@$(node -p "require('$REPO/toolchain.json').npmCli")" ci > /dev/null)
    rm -rf "$OLD_PKGS" && mkdir -p "$OLD_PKGS"
    for p in mnkit fast-sync sim coins; do
      (cd "$OLD_SRC/packages/$p" && npm pack --silent --pack-destination "$OLD_PKGS" > /dev/null)
    done
    OLD_VERSION=$(node -p "require('$OLD_SRC/packages/mnkit/package.json').version")
    old_init() { MNKIT_LOCAL_PACKAGES="$OLD_PKGS" npx --yes --package="$OLD_PKGS/mnkit-$OLD_VERSION.tgz" mnkit init "$@"; }
  else
    echo "▶ upgrading from mnkit@$UPGRADE_FROM ($(npm config get registry))"
    old_init() { npx --yes "mnkit@$UPGRADE_FROM" init "$@"; }
  fi
fi

# The first compile, on a machine without Compact (--fresh-compact) or as is.
first_compile() {
  if [ "$FRESH_COMPACT" != 1 ]; then npm run compile:fast; return; fi
  local fresh_home="$WORK/fresh-home" path= d pin
  pin=$(node -p "require('$REPO/toolchain.json').compact.compiler")
  IFS=: read -ra dirs <<< "$PATH"
  for d in "${dirs[@]}"; do [ -x "$d/compact" ] || path+="${path:+:}$d"; done
  echo "▶ compile:fast without Compact (HOME=$fresh_home): mnkit installs the CLI and compiler $pin"
  env -u COMPACT_DIRECTORY -u COMPACT_INSTALL_DIR -u XDG_BIN_HOME -u XDG_DATA_HOME \
    HOME="$fresh_home" PATH="$path" npm run compile:fast
  test -x "$fresh_home/.local/bin/compact" || { echo "✖ no compact CLI in $fresh_home/.local/bin" >&2; exit 1; }
  test -d "$fresh_home/.compact/versions/$pin" || { echo "✖ compiler $pin not in $fresh_home/.compact" >&2; exit 1; }
  # There was no default compiler, so the pin became it.
  # 0.36.0 prints "<version> (<commit> <date>)"; compare the version alone.
  [ "$(HOME="$fresh_home" "$fresh_home/.local/bin/compact" compile --version | cut -d' ' -f1)" = "$pin" ] \
    || { echo "✖ compiler $pin is not the default in $fresh_home" >&2; exit 1; }
}

# mnkit deploy of every contract of project $1 on the running local network:
# the others first (a constructor may need their address), then $1's own.
# Each must then have an address in deployments/local.json. Each step returns
# its own failure, so this also works where set -e is off.
deploy_all() {
  local primary=$1 c contracts=()
  for c in contract/*.compact; do
    c=$(basename "$c" .compact)
    [ "$c" = "$primary" ] || [ ! -d "contract/managed/$c" ] || contracts+=("$c")
  done
  contracts+=("$primary")
  for c in "${contracts[@]}"; do
    echo "▶ mnkit deploy $c"
    npx mnkit deploy "$c" || return
  done
  node -e '
    const [file, ...names] = process.argv.slice(1);
    const { contracts } = JSON.parse(require("fs").readFileSync(file, "utf8"));
    const missing = names.filter((n) => !/^[0-9a-f]{64}$/.test(contracts[n]?.address ?? ""));
    if (missing.length) { console.error(`✖ no address in ${file} for: ${missing.join(", ")}`); process.exit(1); }
    console.log(`✔ deployed: ${names.map((n) => `${n} ${contracts[n].address}`).join(", ")}`);
  ' deployments/local.json "${contracts[@]}" || return
}

if [ "$FRESH_COMPACT" = 1 ]; then rm -rf "$WORK/fresh-home"; fi

# The project exactly as init writes it: its contract has no circuits yet, and
# it must still typecheck and pass test:sim. An agent's verify loop runs these
# before it changes any code (issue 148). The fixtures all add circuits first.
if [ -z "$UPGRADE_FROM" ]; then
  echo
  echo "━━ bare (init, nothing edited) ━━"
  cd "$WORK"
  rm -rf bare
  init_mnkit bare
  cd "$WORK/bare"
  # The developer's code, so no Midnight Foundation license header (issue 162).
  if grep -rl --exclude-dir=node_modules 'Midnight Foundation' .; then
    echo "✖ init put a Midnight Foundation license header on the files above" >&2
    exit 1
  fi
  npm run compile:fast
  npx mnkit derive
  npm run typecheck
  npm run test:sim
  # A second contract, also without circuits, wired in by derive.
  npx mnkit add contract extra
  npm run compile:fast
  npx mnkit derive
  npm run typecheck
  echo "✔ bare"
fi

for fixture in "${SELECTED[@]}"; do
  src="$FIXTURES/$fixture"
  [ -d "$src/contract" ] || { echo "✖ no fixture $fixture under $FIXTURES" >&2; exit 1; }
  echo
  echo "━━ $fixture ━━"
  cd "$WORK"
  rm -rf "$fixture"
  flags=()
  [ -f "$src/contract/witnesses.ts" ] && flags+=(--witnesses)
  if [ -n "$UPGRADE_FROM" ]; then old_init "$fixture" "${flags[@]}"; else init_mnkit "$fixture" "${flags[@]}"; fi
  cd "$WORK/$fixture"
  test ! -e .npmrc || { echo "✖ init wrote an .npmrc" >&2; exit 1; }
  cp "$src"/contract/*.compact contract/
  first_compile
  npx mnkit derive
  rm -rf "$WORK/$fixture.first" && cp -r . "$WORK/$fixture.first"
  npx mnkit derive > /dev/null
  diff -r --exclude=node_modules --exclude=managed "$WORK/$fixture.first" . \
    || { echo "✖ a second derive changed files" >&2; exit 1; }
  rm -rf "$WORK/$fixture.first"
  if [ -d "$src/overlay" ]; then cp -r "$src/overlay/." .; fi
  if [ -n "$UPGRADE_FROM" ]; then
    echo "▶ mnkit upgrade ($UPGRADE_FROM → $VERSION)"
    new_mnkit upgrade
    leftovers=$(find . -name '*.mnkit-new' -not -path './node_modules/*')
    [ -z "$leftovers" ] || { echo "✖ upgrade left files to merge by hand: $leftovers" >&2; exit 1; }
    MNKIT_LOCAL_PACKAGES="$PKGS" npx mnkit upgrade --check
  fi
  npm run typecheck
  npm run test:sim
  npm run compile
  npx mnkit add ui --contract "$fixture"
  # The plugin's pins (toolchain.json overrides) must survive add ui's
  # incremental install: @swc/core 1.16 fails vite build (issue 151).
  node -e '
    const fs = require("fs"), path = require("path");
    const tc = require(process.argv[1]);
    // Node resolution by hand (the plugin exports no package.json): the
    // nearest node_modules/<name> walking up from dir.
    const find = (name, dir) => {
      for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        const p = path.join(d, "node_modules", name);
        if (fs.existsSync(p)) return p;
        if (d === path.dirname(d)) throw new Error(`${name} not installed`);
      }
    };
    const plugin = find("vite-plugin-top-level-await", "ui");
    const want = (p) => tc.overrides[`vite-plugin-top-level-await/${p}`];
    const bad = ["@swc/core", "uuid"]
      .map((p) => [p, require(path.join(find(p, plugin), "package.json")).version])
      .filter(([p, v]) => v !== want(p));
    if (bad.length) {
      console.error(`✖ add ui installed ${bad.map(([p, v]) => `${p} ${v} (toolchain.json: ${want(p)})`).join(", ")} under vite-plugin-top-level-await`);
      process.exit(1);
    }
  ' "$REPO/toolchain.json"
  npm run typecheck --workspace ui
  npm run test:unit --workspace ui
  npm run build --workspace ui
  if [ "$DEVNET" = 1 ]; then
    NET_UP=$PWD
    npm run validate -- --keep-net
    deploy_all "$fixture"
    npm run env:down
    NET_UP=
  fi
  echo "✔ $fixture"
done
echo
echo "✔ mnkit e2e passed for: ${SELECTED[*]} (work dir $WORK)"
