#!/usr/bin/env bash
# Installs what the tests need on GitHub's Ubuntu: ffmpeg for the videos, and fonts for what the app's own (fonts/) do not have.
# The package servers sometimes hang: each attempt gets 80 seconds, and there are three.
set -u

for attempt in 1 2 3; do
  # A stopped attempt may have left packages half installed.
  if sudo timeout -k 5 80 bash -c '
    export DEBIAN_FRONTEND=noninteractive
    dpkg --configure -a &&
    apt-get update -q &&
    apt-get install -yq ffmpeg fontconfig fonts-noto-core fonts-noto-color-emoji fonts-liberation
  '; then
    exit 0
  fi
  echo "::warning::Installing the packages failed or took too long (attempt $attempt of 3)."
  sleep 3
done
exit 1
