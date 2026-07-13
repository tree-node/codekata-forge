#!/bin/bash
# Monaco Editor のビルド済み AMD 版アセットを client/public/monaco/vs にコピーする。
# npm run setup の一部として実行される(初回およびバージョン更新時のみ必要)。
set -eu
cd "$(dirname "$0")/.."
src="client/node_modules/monaco-editor/min/vs"
dst="client/public/monaco/vs"

if [ ! -d "$src" ]; then
  echo "copy-monaco: $src がありません。先に client の npm install を実行してください。" >&2
  exit 1
fi

if [ -f "$dst/loader.js" ]; then
  echo "copy-monaco: 既にコピー済み ($dst)"
  exit 0
fi

mkdir -p "$(dirname "$dst")"
rm -rf "$dst"
cp -r "$src" "$dst"
echo "copy-monaco: コピー完了 ($dst)"
