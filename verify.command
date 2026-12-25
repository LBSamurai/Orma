#!/bin/zsh -f
set -euo pipefail
umask 077
cd "${0:A:h}"
root="$PWD"
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
py="$root/work/dimos/.venv/bin/python"
if [[ ! -x "$py" || ! -x work/node_modules/.bin/esbuild || ! -d work/agents/node_modules/@modelcontextprotocol/sdk ]]; then
    echo "Missing dependencies. See README.md."
    exit 1
fi
echo "Orma 3.1 offline checks · leave the Go2 off"
t=$(mktemp -d "${TMPDIR:-/tmp}/orma-offline.XXXXXXXX")
trap 'if [[ -n "$t" && "$t" == */orma-offline.* ]]; then /bin/rm -rf -- "$t"; fi' EXIT
mkdir -p "$t/work/dimos"
cp LICENSE NOTICE "$t/"
ln -s "$root/work/node_modules" "$t/work/node_modules"
ln -s "$root/work/dimos/.venv" "$t/work/dimos/.venv"
cp work/dimos/*.py "$t/work/dimos/"
src=work/dimos/panel
cp -R "$src" "$t/work/dimos/panel"
cd "$t/work/dimos"
"$py" -B -m unittest test_account test_battery
cd panel
"$py" -B -m unittest test_sensors test_receiver test_posture test_manual
export ORMA_TEST_BRUSH="$root/work/tools3d/brush-app-aarch64-apple-darwin/brush_app"
if [[ ! -x "$ORMA_TEST_BRUSH" ]]; then unset ORMA_TEST_BRUSH; fi
"$py" -B -m unittest test_capture
"$py" -B -m unittest test_reconstruction
unset ORMA_TEST_BRUSH
zsh -f build.zsh
app="$t/outputs/macos/Orma-3.1/Orma.app"
codesign --verify --strict "$app"
"$py" -IB - "$app" <<'PY'
from pathlib import Path
import sys
a=Path(sys.argv[1])
sys.path.insert(0,str(a/'Contents/Resources/dimos/panel'))
import sensors
sensors.validate()
assert (a.parents[3]/'work/dimos/.venv/bin/python').is_file()
assert not list((a/'Contents/Resources').rglob('*.wav'))
for f in ['Guide.txt','Licenses.txt','symbols.css','commands.css','index.html','model.js','panel.js','style.css']:
    assert (a/'Contents/Resources'/f).stat().st_size>0, f
notices=(a/'Contents/Resources/Licenses.txt').read_bytes()
for f in ['NOTICE','LICENSE','ui/Three-LICENSE.txt','ui/Unitree-LICENSE.txt','ui/Tools3D-Licenses.txt']:
    source=Path(f) if f.startswith('ui/') else a.parents[3]/f
    assert source.read_bytes() in notices, f
PY
node test-route.mjs
node test-home.mjs
for f in Kitchen3D/{preview.splat,preview.bin,views.json,reconstruction.json} scans.css navigation.css dimos/panel/{reconstruction,capture}.py; do
        [[ -s "$app/Contents/Resources/$f" ]]
done
node test-lidar.mjs
node test-floor.mjs
node test-threshold.mjs
node test-navigation.mjs
node test-navigation.cjs
node test-live-color.mjs
node test-3d.cjs
node test-scene-route.cjs
node test-mapping.cjs
node test-driving.cjs
node --no-warnings test-motions.mjs
node test-interface.cjs
node test-availability.cjs
node test-rotation.cjs
node test-keyboard.cjs
node test-ui.cjs
node test-simulation.cjs
node test-commands.cjs
node test-paths.cjs
node test-agents.cjs
IMAGES=. node test-visuals.cjs
unset IMAGES
zsh -f test-local.zsh
zsh -f "$root/work/agents/verify.zsh" "$PWD"
echo "Offline checks passed. No commands sent to the Go2."
