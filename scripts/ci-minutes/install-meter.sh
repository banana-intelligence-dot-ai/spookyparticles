#!/usr/bin/env bash
# Install the meter from a commit into ~/SpookyMeter/bin (mode 700) and record the sha in VERSION.
# Usage, from anywhere, with the sparse clone at ~/SpookyMeter/repo:
#   install-meter.sh <sha>                       the sha must be an ancestor of origin/master
#   install-meter.sh --allow-unmerged <sha>      one-off for a reviewed PR head; prints a warning
# For --allow-unmerged, fetch the PR branch into the clone first so the sha exists there.
set -eu
allow=0
if [ "${1:-}" = "--allow-unmerged" ]; then allow=1; shift; fi
sha="${1:?usage: install-meter.sh [--allow-unmerged] <sha>}"
repo="${METER_REPO:-$HOME/SpookyMeter/repo}"
bin="$HOME/SpookyMeter/bin"
git -C "$repo" fetch -q origin master
full="$(git -C "$repo" rev-parse --verify "$sha^{commit}")"
if ! git -C "$repo" merge-base --is-ancestor "$full" origin/master; then
  if [ "$allow" -ne 1 ]; then
    echo "refusing: $full is not on origin/master" >&2
    exit 1
  fi
  echo "WARNING: installing $full, which is NOT on origin/master. Re-install from master after merge." >&2
fi
mkdir -p "$bin"
chmod 700 "$bin"
for f in billing-meter.py run-meter.sh; do
  git -C "$repo" show "$full:scripts/ci-minutes/$f" > "$bin/$f.new"
  chmod 700 "$bin/$f.new"
  mv "$bin/$f.new" "$bin/$f"
done
echo "$full" > "$bin/VERSION"
echo "installed $full"
