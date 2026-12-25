#!/bin/zsh -f
# Optional reconstruction tools, separate from the Go2 environment.
set -eu
umask 077
cd "$0:A:h"
[[ $(uname -m) == arm64 ]] || { echo "This version requires Apple silicon."; exit 1; }
home3="$PWD/tools3d"
mkdir -p "$home3"
temp3="$(mktemp -d "$home3/install.XXXXXXXX")"
trap 'rm -rf -- "$temp3"' EXIT
cd "$temp3"
archive=brush-app-aarch64-apple-darwin
curl -fsSL --retry 2 -o brush.tar.xz "https://github.com/ArthurBrussee/brush/releases/download/v0.3.0/$archive.tar.xz"
echo "65b2631398c839be3c1d4d7160fe2326389dec87830aac0710985e6690a1048c  brush.tar.xz" | shasum -a 256 -c -
curl -fsSL --retry 2 -o pycolmap.whl 'https://files.pythonhosted.org/packages/5a/1c/a3a80bb2a2b705b2e94074498fcd8a9de031f16a14fedaeb9a3628e7abb0/pycolmap-4.2.1-cp312-cp312-macosx_14_0_arm64.whl'
echo "1cacb57103909bb0adec666b06122add8ea8024682d83fc5903145e01297f243  pycolmap.whl" | shasum -a 256 -c -
tar -xf brush.tar.xz
unzip -qo pycolmap.whl -d python
"./$archive/brush_app" --version
"$home3/../dimos/.venv/bin/python" -IB -c 'import sys; sys.path.insert(0,"python"); import pycolmap; print("PyCOLMAP",pycolmap.__version__)'
for directory in "$archive" python; do
    if [[ -e "$home3/$directory" ]]; then
        mv "$home3/$directory" "$home3/$directory.$(date +%s).previous"
    fi
    mv "$directory" "$home3/$directory"
done
echo "3D tools installed."
