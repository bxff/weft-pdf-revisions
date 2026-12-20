#!/bin/sh
set -eu

# The browser client is part of the Weft repository, not the CLI package.
# Pull only its workspaces and Rust sources. Nothing is fetched at plugin runtime.
revision=06a08deb570e779c1f75cb238ad57f4175d4b4d4
if [ ! -d .weft/.git ]; then
  git init -q .weft
  git -C .weft remote add origin https://github.com/bxff/weft.git
  git -C .weft sparse-checkout set device packages/rm-format packages/rm-ink packages/sync-engine
fi
if ! git -C .weft cat-file -e "$revision^{commit}" 2>/dev/null; then
  git -C .weft fetch --no-tags --depth=1 --filter=blob:none origin "$revision"
fi
git -C .weft checkout --quiet --detach "$revision"
sh .weft/device/revisions/build.sh
