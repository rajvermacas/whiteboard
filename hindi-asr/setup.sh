#!/bin/sh
# Builds the Hindi dictation helper and downloads its two models (about 34 MB) from Hugging Face.
set -eu
cd "$(dirname "$0")"
BASE=https://huggingface.co/TelegramMessenger/TinyASR/resolve/a0af25f631486ab93cc7dcc692123e968d31830d/models

fetch() {   # name, SHA-256 of the .gz
  [ -f "models/$1" ] && return
  curl -fL --progress-bar -o "models/$1.gz" "$BASE/$1.gz"
  echo "$2  models/$1.gz" | shasum -a 256 -c -
  gunzip "models/$1.gz"
}

cargo build --release --locked
mkdir -p models
fetch hi-mr-ur.tzf e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed
fetch silero_vad.onnx 4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13
