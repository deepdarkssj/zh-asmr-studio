#!/usr/bin/env bash
set -euo pipefail

# One-click environment setup for RunPod / AutoDL / Vast.ai / Ubuntu 24.04 cloud GPU instances.
# Usage: bash deploy/cloud-gpu/setup-cloud-gpu.sh [--skip-pull]

SKIP_PULL=0
for arg in "$@"; do
  case "$arg" in
    --skip-pull) SKIP_PULL=1 ;;
    -h|--help)
      echo "Usage: bash deploy/cloud-gpu/setup-cloud-gpu.sh [--skip-pull]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

echo "[1/5] Checking OS packages (libvulkan1, vulkan-tools, ffmpeg, curl)..."
if command -v apt-get >/dev/null 2>&1; then
  SUDO=""
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  fi
  $SUDO apt-get update
  $SUDO apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg libvulkan1 vulkan-tools jq
else
  echo "Warning: apt-get not found; please ensure curl, ffmpeg, and Vulkan loader are installed."
fi

echo "[2/5] Installing speech.cpp (GPU Vulkan / CPU)..."
if ! command -v speech >/dev/null 2>&1 && [ ! -x "${HOME}/.local/bin/speech" ]; then
  f="$(mktemp)"
  curl -fsSL -o "$f" https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh
  sh "$f" --no-modify-path
  rm -f "$f"
fi

echo "[3/5] Installing irodori-cpu v0.2.0 (for 24 GB VRAM OOM-safe hybrid mode)..."
if ! command -v irodori-cpu >/dev/null 2>&1 && [ ! -x "${HOME}/.local/bin/irodori-cpu" ]; then
  g="$(mktemp)"
  curl -fsSL -o "$g" https://raw.githubusercontent.com/nyosegawa/irodori-cpu/v0.2.0/install.sh
  sh "$g" --version 0.2.0 --no-modify-path
  rm -f "$g"
fi

export PATH="${HOME}/.local/bin:${PATH}"
SPEECH_BIN="$(command -v speech)"
echo "Installed speech: $("$SPEECH_BIN" --version)"

echo "[4/5] Verifying GPU / Vulkan visibility..."
DEVICES="$("$SPEECH_BIN" devices 2>&1 || true)"
echo "$DEVICES"
if ! echo "$DEVICES" | grep -qi "vulkan"; then
  cat <<'EOF'
WARNING: No Vulkan GPU device detected by `speech devices`!
Common cloud GPU fixes:
  1. Ensure container runs with NVIDIA_DRIVER_CAPABILITIES=all (includes graphics/vulkan ICD).
  2. Check /usr/share/vulkan/icd.d/nvidia_icd.json exists.
  3. On Ubuntu host with NVIDIA driver installed, try: apt-get install -y libnvidia-gl-<driver-major>
  4. Verify via: vulkaninfo --summary
EOF
fi

if [ "$SKIP_PULL" -eq 0 ]; then
  echo "[5/5] Pre-pulling models into ${SPEECH_MODEL_DIR:-$HOME/.cache/speech.cpp/models}..."
  "$SPEECH_BIN" pull drama-3
  "$SPEECH_BIN" pull irodori-tts-v5
  "$SPEECH_BIN" pull qwen3-asr-0.6b
  "$SPEECH_BIN" pull haas-ja-v1.5
else
  echo "[5/5] Skipping model downloads (--skip-pull)."
fi

echo "Setup complete! Start the studio with:"
echo "  bash deploy/cloud-gpu/start-cloud.sh --vram-mode auto"
