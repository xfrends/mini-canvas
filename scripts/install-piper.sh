#!/usr/bin/env bash
# Install local text-to-speech for the Video tab (voice-over made on this computer).
#
# Downloads Piper (https://github.com/rhasspy/piper) and one or more voices into
# ~/.local/share/mini-canvas/piper/ (or $PIPER_DIR). Mini Canvas finds it there by itself.
# Nothing is installed system-wide and no root access is needed.
#
# Needs: curl, tar. Computer: 64-bit Linux or macOS, 2 CPU cores, 2 GB of memory, 300 MB of disk.
#
#   scripts/install-piper.sh                          # Indonesian and English (US), ~60 MB each
#   scripts/install-piper.sh en_GB-alan-medium        # other voices, by their Piper name
#
# Voices: https://rhasspy.github.io/piper-samples/ (the name looks like id_ID-news_tts-medium).
set -euo pipefail

PIPER_VERSION="2023.11.14-2"
# The release of the voices that goes with this Piper. The newest voices ("main") are made for a later
# Piper: this one stops at their settings file with "Phonemes must be one codepoint".
VOICES_VERSION="b4e358ffcb232591bf73a540e70f7de528e4174a"
DIR="${PIPER_DIR:-$HOME/.local/share/mini-canvas/piper}"

for tool in curl tar; do
  command -v "$tool" >/dev/null || { echo "Missing '$tool'. Install it and run this script again." >&2; exit 1; }
done

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) BUILD="linux_x86_64" ;;
  Linux-aarch64 | Linux-arm64) BUILD="linux_aarch64" ;;
  Darwin-x86_64) BUILD="macos_x64" ;;
  Darwin-arm64) BUILD="macos_aarch64" ;;
  *) echo "Piper has no build for this computer ($(uname -s) $(uname -m)). Use the API voice instead." >&2; exit 1 ;;
esac

if [ "$#" -eq 0 ]; then
  set -- id_ID-news_tts-medium en_US-lessac-medium
fi

mkdir -p "$DIR/voices"

if [ ! -x "$DIR/piper/piper" ] || [ "$(cat "$DIR/version" 2>/dev/null)" != "$PIPER_VERSION" ]; then
  echo "==> Downloading Piper $PIPER_VERSION"
  rm -rf "$DIR/piper"
  curl -fL --progress-bar "https://github.com/rhasspy/piper/releases/download/$PIPER_VERSION/piper_$BUILD.tar.gz" | tar -xz -C "$DIR"
  echo "$PIPER_VERSION" > "$DIR/version"
fi

for VOICE in "$@"; do
  # id_ID-news_tts-medium -> id/id_ID/news_tts/medium/
  if [[ ! "$VOICE" =~ ^([a-z]{2,3})_([A-Z]{2})-([A-Za-z0-9_]+)-([a-z_]+)$ ]]; then
    echo "Not a Piper voice name: '$VOICE' (expected something like id_ID-news_tts-medium)." >&2
    exit 1
  fi
  URL="https://huggingface.co/rhasspy/piper-voices/resolve/$VOICES_VERSION/${BASH_REMATCH[1]}/${BASH_REMATCH[1]}_${BASH_REMATCH[2]}/${BASH_REMATCH[3]}/${BASH_REMATCH[4]}/$VOICE.onnx"
  if [ ! -s "$DIR/voices/$VOICE.onnx" ] || [ ! -s "$DIR/voices/$VOICE.onnx.json" ]; then
    echo "==> Downloading the voice $VOICE"
    curl -fL --progress-bar -o "$DIR/voices/$VOICE.onnx.part" "$URL"
    curl -fsSL -o "$DIR/voices/$VOICE.onnx.json" "$URL.json"
    mv "$DIR/voices/$VOICE.onnx.part" "$DIR/voices/$VOICE.onnx"
  fi
done

echo "==> Done: $DIR"
echo "    Open the Video tab: the voice-over can now be made on this computer."
