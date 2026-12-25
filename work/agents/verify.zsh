#!/bin/zsh -f
set -euo pipefail
umask 077
cd "${0:A:h}"
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
t=$(mktemp -d /tmp/orma-ai-XXXXXXXX)
trap 'if [[ "$t" == /tmp/orma-ai-* ]]; then /bin/rm -rf -- "$t"; fi' EXIT
src="${1:-$PWD/../dimos/panel}"
node --test agents.test.mjs
sed '/^@main struct Orma/,$d' "$src/Orma.swift" > "$t/Host.swift"
extra=()
if [[ -f "$src/Scans.swift" ]]; then extra=("$src/Scans.swift"); fi
xcrun swiftc "${extra[@]}" -swift-version 5 -target arm64-apple-macosx14.0 "$t/Host.swift" "$src"/{Keychain,Controls,Interface,Agents}.swift TestAgents.swift -framework Vision -framework AppKit -framework WebKit -framework Security -o "$t/check"
"$t/check" "$t" "$src/ui/index.html"
