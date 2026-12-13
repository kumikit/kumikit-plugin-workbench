#!/bin/sh
# Lists or packs the first-party plugins in kumikit-plugin-workbench.
# Usage:
#   sh scripts/pack.sh --list
#   sh scripts/pack.sh <out-dir> [plugin-id ...]
set -eu

KUMIKIT_BIN=${KUMIKIT_BIN:-kumikit}
MANIFESTS="terminal/plugin.toml ui-terminal/package/plugin.toml files/plugin.toml ui-files/package/plugin.toml ui-browser/package/plugin.toml"

read_field() {
  python3 -c 'import sys, tomllib; print(tomllib.load(open(sys.argv[1], "rb"))[sys.argv[2]])' "$1" "$2"
}

if [ "${1:-}" = "--list" ]; then
  for m in $MANIFESTS; do
    [ -f "$m" ] || continue
    id=$(read_field "$m" id)
    ver=$(read_field "$m" version)
    short=${id#kumikit.}
    printf '%s %s %s-v%s\n' "$id" "$ver" "$short" "$ver"
  done
  exit 0
fi

OUT=${1:?usage: scripts/pack.sh <out-dir> [plugin-id ...]}
shift
WANT=" $* "

mkdir -p "$OUT"
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/kk-pack.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT

want_id() {
  [ "$WANT" = "  " ] && return 0
  case "$WANT" in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

if [ -f "terminal/plugin.toml" ]; then
  id=$(read_field "terminal/plugin.toml" id)
  ver=$(read_field "terminal/plugin.toml" version)
  if want_id "$id"; then
    wasm="target/wasm32-wasip2/release/kumikit_terminal.wasm"
    if [ ! -f "$wasm" ]; then
      echo "missing $wasm — run: cargo build --target wasm32-wasip2 --release -p kumikit-terminal" >&2
      exit 1
    fi
    d="$STAGE/terminal"
    mkdir -p "$d"
    cp terminal/plugin.toml terminal/README.md terminal/settings.schema.json "$d/"
    cp "$wasm" "$d/plugin.wasm"
    "$KUMIKIT_BIN" plugin pack "$d" -o "$OUT/$id-$ver.kkp"
  fi
fi

if [ -f "ui-terminal/package/plugin.toml" ]; then
  id=$(read_field "ui-terminal/package/plugin.toml" id)
  ver=$(read_field "ui-terminal/package/plugin.toml" version)
  if want_id "$id"; then
    if [ ! -f "ui-terminal/package/dist/panel.js" ]; then
      echo "missing ui-terminal/package/dist/panel.js — run: (cd ui-terminal && npm run build)" >&2
      exit 1
    fi
    "$KUMIKIT_BIN" plugin pack ui-terminal/package -o "$OUT/$id-$ver.kkp"
  fi
fi

if [ -f "files/plugin.toml" ]; then
  id=$(read_field "files/plugin.toml" id)
  ver=$(read_field "files/plugin.toml" version)
  if want_id "$id"; then
    wasm="target/wasm32-wasip2/release/kumikit_files.wasm"
    if [ ! -f "$wasm" ]; then
      echo "missing $wasm — run: cargo build --target wasm32-wasip2 --release -p kumikit-files" >&2
      exit 1
    fi
    d="$STAGE/files"
    mkdir -p "$d"
    cp files/plugin.toml files/README.md "$d/"
    cp "$wasm" "$d/plugin.wasm"
    "$KUMIKIT_BIN" plugin pack "$d" -o "$OUT/$id-$ver.kkp"
  fi
fi

if [ -f "ui-files/package/plugin.toml" ]; then
  id=$(read_field "ui-files/package/plugin.toml" id)
  ver=$(read_field "ui-files/package/plugin.toml" version)
  if want_id "$id"; then
    if [ ! -f "ui-files/package/dist/panel.js" ]; then
      echo "missing ui-files/package/dist/panel.js — run: (cd ui-files && npm run build)" >&2
      exit 1
    fi
    "$KUMIKIT_BIN" plugin pack ui-files/package -o "$OUT/$id-$ver.kkp"
  fi
fi

if [ -f "ui-browser/package/plugin.toml" ]; then
  id=$(read_field "ui-browser/package/plugin.toml" id)
  ver=$(read_field "ui-browser/package/plugin.toml" version)
  if want_id "$id"; then
    if [ ! -f "ui-browser/package/dist/index.js" ]; then
      echo "missing ui-browser/package/dist/index.js — run: (cd ui-browser && npm run build)" >&2
      exit 1
    fi
    "$KUMIKIT_BIN" plugin pack ui-browser/package -o "$OUT/$id-$ver.kkp"
  fi
fi
