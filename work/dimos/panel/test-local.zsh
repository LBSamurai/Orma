#!/bin/zsh -f
set -eu
cd "${0:A:h}"
mkdir -p test-local
sed '/^@main struct Orma/,$d' Orma.swift > test-local/Host.swift
flags=()
if [[ -n "${IMAGES:-}" ]]; then flags=(-D CAPTURE); fi
xcrun swiftc -D TEST_LOCALE "${flags[@]}" -swift-version 5 -target arm64-apple-macosx14.0 test-local/Host.swift Keychain.swift Controls.swift Interface.swift Scans.swift Agents.swift TestLocal.swift -framework Vision -framework AppKit -framework WebKit -framework Security -o test-local/check
test-local/check
