#!/usr/bin/env bash
# Usage: push_state.sh <dir> <message>. Publishes the JSON files in <dir> to the orphan branch yt-state,
# creating the branch with ONLY state files if it does not exist. <dir>/queue, when present, replaces the queue.
# Works through a private git index: the checkout is never switched and nothing on disk is changed.
set -euo pipefail
src=$(cd "$1" && pwd); msg=$2
cd "$(git rev-parse --show-toplevel)"
export GIT_INDEX_FILE="$(mktemp -d)/index"
put_text() { git update-index --add --cacheinfo "100644,$(printf '%s' "$1" | git hash-object -w --stdin),$2"; }
put_file() { git update-index --add --cacheinfo "100644,$(git hash-object -w "$1"),$2"; }
parent=''
if git ls-remote --exit-code --heads origin yt-state >/dev/null 2>&1; then
  git fetch -q origin yt-state
  parent=$(git rev-parse FETCH_HEAD)
  git read-tree "$parent"
else
  put_text '{"fingerprints":[]}' used_topics.json
  put_text '[]' uploads_log.json
  put_text '{}' analytics.json
  put_text '{"avoidHookStyles":[],"sharpenBeat1":false,"followUpQueue":[]}' learning_feedback.json
fi
for f in "$src"/*.json; do if [ -f "$f" ]; then put_file "$f" "$(basename "$f")"; fi; done
if [ -d "$src/queue" ]; then
  git ls-files queue | while IFS= read -r p; do git update-index --force-remove "$p"; done
  for f in "$src"/queue/*; do if [ -f "$f" ]; then put_file "$f" "queue/$(basename "$f")"; fi; done
fi
tree=$(git write-tree)
if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then echo '[JarvisYT] state unchanged'; exit 0; fi
commit=$(git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit-tree "$tree" ${parent:+-p "$parent"} -m "$msg")
git push -q origin "$commit:refs/heads/yt-state"
