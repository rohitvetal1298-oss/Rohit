#!/usr/bin/env bash
# Optional: the workflows create yt-state on first run. Run from the repo root to create it up front.
set -euo pipefail
bash "$(dirname "$0")/push_state.sh" "$(mktemp -d)" 'Initialize JarvisYT state branch'
