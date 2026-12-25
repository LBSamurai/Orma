#!/bin/zsh -f
set -eu
cd "${0:A:h}"
out="${1:-../../../outputs/macos/Orma-3.1/Orma.app}"
mkdir -p "$out/Contents/MacOS" "$out/Contents/Resources"
xcrun swift GenerateSymbols.swift
../../node_modules/.bin/esbuild panel.js --bundle --platform=browser --minify --outfile=ui/panel.js
{
    cat ../../../NOTICE ../../../LICENSE
    printf '\n\nThird-party notices\n\n'
    cat ui/Three-LICENSE.txt
    printf '\n'
    cat ui/Unitree-LICENSE.txt
    printf '\n'
    cat ui/Tools3D-Licenses.txt
} > ui/Licenses.txt
cp ui/{Orma.icns,index.html,model.js,panel.js,style.css,commands.css,scans.css,navigation.css,survey.css,symbols.css,kitchen.png,Guide.txt,Licenses.txt} "$out/Contents/Resources/"
mkdir -p "$out/Contents/Resources/figure"
cp ui/figure/*.webp "$out/Contents/Resources/figure/"
mkdir -p "$out/Contents/Resources/Kitchen3D"
cp Kitchen3D/{preview.bin,preview.splat,views.json,reconstruction.json} "$out/Contents/Resources/Kitchen3D/"
mkdir -p "$out/Contents/Resources/dimos/panel"
cp sensors.py receiver.py posture.py manual.py capture.py reconstruction.py commands.json "$out/Contents/Resources/dimos/panel/"
cp ../account.py ../battery.py "$out/Contents/Resources/dimos/"
cat > "$out/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Orma</string>
<key>CFBundleDisplayName</key><string>Orma</string>
<key>CFBundleIdentifier</key><string>local.orma.monitor</string>
<key>CFBundleExecutable</key><string>Orma</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>32</string>
<key>CFBundleShortVersionString</key><string>3.1</string>
<key>CFBundleIconFile</key><string>Orma</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSLocalNetworkUsageDescription</key><string>Receive camera, LiDAR and status data from your Go2 PRO on the local network.</string>
</dict></plist>
PLIST
xcrun swiftc -swift-version 5 -target arm64-apple-macosx14.0 -O Orma.swift Keychain.swift Controls.swift Interface.swift Scans.swift Agents.swift -framework Vision -framework AppKit -framework WebKit -framework Security -o "$out/Contents/MacOS/Orma"
codesign --force --sign - --timestamp=none "$out"
codesign --verify --strict "$out"
