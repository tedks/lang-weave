#!/usr/bin/env bash
set -euo pipefail

: "${LANG_WEAVE_CHROMIUM:?Supply a local Chromium executable via --test_env}"
bun_path="$TEST_SRCDIR/$1"
export LANG_WEAVE_PLAYWRIGHT="$TEST_SRCDIR/$2"
root="$TEST_SRCDIR/$TEST_WORKSPACE"
cd "$TEST_TMPDIR"
# The packager verifies regular files and refuses symlinks (including Bazel runfiles).
cp -LR "$root"/{extension,LICENSE,LICENSE-MIT,NOTICE,tests} .
"$bun_path" extension/scripts/package.mjs --store --out dist
shopt -s nullglob
archives=(dist/*-store.zip)
[[ ${#archives[@]} == 1 ]]
export LANG_WEAVE_WELCOME_EXTENSION="$TEST_TMPDIR/unpacked"
python3 -m zipfile -e "${archives[0]}" "$LANG_WEAVE_WELCOME_EXTENSION"
sha256sum "${archives[0]}"
exec "$bun_path" tests/store_site_grant.mjs
