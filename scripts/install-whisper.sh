#!/usr/bin/env bash
# Install local speech-to-text for the Video tab (subtitles and automatic cuts).
#
# Builds whisper.cpp (https://github.com/ggml-org/whisper.cpp) and downloads a speech model into
# ~/.local/share/mini-canvas/whisper/ (or $WHISPER_DIR). Mini Canvas finds it there by itself.
# Nothing is installed system-wide and no root access is needed.
#
# Needs: git, a C++ compiler (g++ or clang++), make, curl. CMake is downloaded if it is missing.
#
#   scripts/install-whisper.sh            # the default model (multilingual, ~570 MB)
#   scripts/install-whisper.sh small      # a smaller, faster, less accurate model (~190 MB)
set -euo pipefail

WHISPER_VERSION="v1.9.6"
CMAKE_VERSION="3.31.6"
DIR="${WHISPER_DIR:-$HOME/.local/share/mini-canvas/whisper}"

case "${1:-turbo}" in
  turbo) MODEL="ggml-large-v3-turbo-q5_0.bin" ;;
  small) MODEL="ggml-small-q5_1.bin" ;;
  *) echo "Unknown model '$1'. Use: turbo (default) or small." >&2; exit 1 ;;
esac

for tool in git make curl; do
  command -v "$tool" >/dev/null || { echo "Missing '$tool'. Install it and run this script again." >&2; exit 1; }
done
command -v g++ >/dev/null || command -v clang++ >/dev/null || { echo "Missing a C++ compiler (g++ or clang++)." >&2; exit 1; }

mkdir -p "$DIR"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

CMAKE="cmake"
if ! command -v cmake >/dev/null; then
  [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || { echo "Missing 'cmake'. Install it and run this script again." >&2; exit 1; }
  echo "==> Downloading CMake $CMAKE_VERSION (used only for this build)"
  curl -fL --progress-bar "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-linux-x86_64.tar.gz" | tar -xz -C "$BUILD"
  CMAKE="$BUILD/cmake-$CMAKE_VERSION-linux-x86_64/bin/cmake"
fi

if [ ! -x "$DIR/whisper-cli" ] || [ "$(cat "$DIR/version" 2>/dev/null)" != "$WHISPER_VERSION" ]; then
  echo "==> Building whisper.cpp $WHISPER_VERSION"
  git clone --quiet --depth 1 --branch "$WHISPER_VERSION" https://github.com/ggml-org/whisper.cpp "$BUILD/src"
  "$CMAKE" -S "$BUILD/src" -B "$BUILD/out" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF >/dev/null
  "$CMAKE" --build "$BUILD/out" --target whisper-cli -j "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)" >/dev/null
  cp "$BUILD/out/bin/whisper-cli" "$DIR/whisper-cli"
  echo "$WHISPER_VERSION" > "$DIR/version"
fi

if [ ! -s "$DIR/$MODEL" ]; then
  echo "==> Downloading the speech model ($MODEL)"
  curl -fL --progress-bar -o "$DIR/$MODEL.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$MODEL"
  mv "$DIR/$MODEL.part" "$DIR/$MODEL"
fi
# The server uses whatever model.bin points to.
ln -sf "$MODEL" "$DIR/model.bin"

echo "==> Done: $DIR"
echo "    Restart Mini Canvas; the Video tab can now transcribe clips."
