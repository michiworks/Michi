#!/usr/bin/env bash
# Runs cold-start captures against the checkout containing this script.
set -euo pipefail
prefix=${1:?usage: bench-startup-series.sh LABEL [RUNS]}
runs=${2:-3}
[[ "$prefix" =~ ^[[:alnum:]_.-]+$ && "$runs" =~ ^[1-9][0-9]*$ ]] || exit 2
repo=$(cd "$(dirname "$0")/.." && pwd)
art="$repo/docs/superpowers/electron45"
mkdir -p "$art"
for ((i=1; i<=runs; i++)); do
  report="$art/bench-$prefix-$i.txt"
  if ! env -u ELECTRON_RUN_AS_NODE MICHI_DATA_DIR="$art/data" \
    MICHI_DEV_INSTANCE_ID=bench-electron45 \
    bash "$repo/scripts/bench-startup.sh" "$prefix-$i" > "$report" 2>&1; then
    tail -n 20 "$report" >&2
    exit 1
  fi
  sed -n '/STARTUP ANALYSIS/,$p' "$report"
done
