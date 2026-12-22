#!/usr/bin/env bash
set -euo pipefail

# One-click environment setup for RunPod / AutoDL / Vast.ai / Kaggle (T4 x2) / Colab (A100/L4/T4).
# Usage: bash deploy/cloud-gpu/setup-cloud-gpu.sh [--skip-pull] [--ensure-node]

SKIP_PULL=0
ENSURE_NODE=0
for arg in "$@"; do
  case "$arg" in
    --skip-pull) SKIP_PULL=1 ;;
    --ensure-node) ENSURE_NODE=1 ;;
    -h|--help)
      echo "Usage: bash deploy/cloud-gpu/setup-cloud-gpu.sh [--skip-pull] [--ensure-node]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

echo "[1/5] Checking OS packages (libvulkan1, vulkan-tools, ffmpeg, curl)..."
if command -v apt-get >/dev/null 2>&1; then
  $SUDO apt-get update
  $SUDO apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg libvulkan1 vulkan-tools jq xz-utils
else
  echo "Warning: apt-get not found; please ensure curl, ffmpeg, and Vulkan loader are installed."
fi

export PATH="${HOME}/.local/bin:${PATH}"

if [ "$ENSURE_NODE" -eq 1 ]; then
  NODE_MAJOR=0
  if command -v node >/dev/null 2>&1; then
    NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  fi
  if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
    echo "Installing Node.js 22 LTS into ${HOME}/.local/node..."
    NODE_VERSION="${NODE_VERSION:-v22.14.0}"
    NODE_DIR="${HOME}/.local/node"
    NODE_TARBALL="node-${NODE_VERSION}-linux-x64.tar.xz"
    tmp_tar="$(mktemp)"
    curl -fsSL -o "$tmp_tar" "https://nodejs.org/dist/${NODE_VERSION}/${NODE_TARBALL}"
    rm -rf "$NODE_DIR"
    mkdir -p "$NODE_DIR" "${HOME}/.local/bin"
    tar -xJf "$tmp_tar" -C "$NODE_DIR" --strip-components=1
    rm -f "$tmp_tar"
    ln -sf "${NODE_DIR}/bin/node" "${HOME}/.local/bin/node"
    ln -sf "${NODE_DIR}/bin/npm" "${HOME}/.local/bin/npm"
    ln -sf "${NODE_DIR}/bin/npx" "${HOME}/.local/bin/npx"
    ln -sf "${NODE_DIR}/bin/corepack" "${HOME}/.local/bin/corepack"
  fi
  echo "Node.js ready: $(node -v)"
  if ! command -v pnpm >/dev/null 2>&1 && command -v corepack >/dev/null 2>&1; then
    corepack enable || true
    corepack prepare pnpm@12.14.0 --activate || true
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    npm install -g pnpm@12.14.0 --prefix "${HOME}/.local"
  fi
  echo "pnpm ready: $(pnpm -v)"
fi

echo "[2/5] Installing speech.cpp (GPU Vulkan / CPU)..."
if ! command -v speech >/dev/null 2>&1 && [ ! -x "${HOME}/.local/bin/speech" ]; then
  f="$(mktemp)"
  curl -fsSL -o "$f" https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh
  sh "$f" --no-modify-path
  rm -f "$f"
fi

echo "[3/5] Installing irodori-cpu v0.2.0 (for 24 GB / 16 GB OOM-safe hybrid modes)..."
if ! command -v irodori-cpu >/dev/null 2>&1 && [ ! -x "${HOME}/.local/bin/irodori-cpu" ]; then
  g="$(mktemp)"
  curl -fsSL -o "$g" https://raw.githubusercontent.com/nyosegawa/irodori-cpu/v0.2.0/install.sh
  sh "$g" --version 0.2.0 --no-modify-path
  rm -f "$g"
fi

SPEECH_BIN="$(command -v speech)"
echo "Installed speech: $("$SPEECH_BIN" --version)"

find_nvidia_vulkan_lib() {
  if command -v ldconfig >/dev/null 2>&1; then
    if ldconfig -p 2>/dev/null | grep -q "libEGL_nvidia.so.0"; then
      echo "libEGL_nvidia.so.0"
      return 0
    fi
    if ldconfig -p 2>/dev/null | grep -q "libGLX_nvidia.so.0"; then
      echo "libGLX_nvidia.so.0"
      return 0
    fi
  fi
  for candidate in \
    /usr/lib/x86_64-linux-gnu/libEGL_nvidia.so.0 \
    /usr/lib/x86_64-linux-gnu/libGLX_nvidia.so.0; do
    if [ -f "$candidate" ]; then
      basename "$candidate"
      return 0
    fi
  done
  return 1
}

has_speech_gpu() {
  local raw=""
  raw="$("$SPEECH_BIN" devices --json 2>/dev/null || true)"
  if [ -n "$raw" ] && command -v node >/dev/null 2>&1; then
    RAW_JSON="$raw" node -e '
      const d = JSON.parse(process.env.RAW_JSON || "{}");
      const ok = (Array.isArray(d.devices) ? d.devices : []).some((x) => x && x.kind === "gpu");
      process.exit(ok ? 0 : 1);
    ' 2>/dev/null
    return $?
  fi
  echo "$("$SPEECH_BIN" devices 2>&1 || true)" | grep -qi "vulkan"
}

echo "[4/5] Verifying GPU / Vulkan visibility..."
if command -v nvidia-smi >/dev/null 2>&1 && ! has_speech_gpu; then
  echo "NVIDIA GPU found via nvidia-smi, but speech.cpp cannot see Vulkan yet. Attempting auto-repair..."
  NV_LIB="$(find_nvidia_vulkan_lib || true)"
  if [ -z "$NV_LIB" ] && command -v apt-get >/dev/null 2>&1; then
    DRV_MAJOR="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -n 1 | cut -d'.' -f1 | tr -d '[:space:]' || true)"
    if [[ "$DRV_MAJOR" =~ ^[0-9]+$ ]]; then
      echo "Installing libnvidia-gl-${DRV_MAJOR} (best-effort)..."
      $SUDO apt-get install -y --no-install-recommends "libnvidia-gl-${DRV_MAJOR}" || true
      $SUDO ldconfig || true
      NV_LIB="$(find_nvidia_vulkan_lib || true)"
    fi
  fi
  if [ -n "$NV_LIB" ]; then
    if [ ! -f /etc/vulkan/icd.d/nvidia_icd.json ] && [ ! -f /usr/share/vulkan/icd.d/nvidia_icd.json ]; then
      echo "Writing /etc/vulkan/icd.d/nvidia_icd.json pointing to ${NV_LIB}..."
      $SUDO mkdir -p /etc/vulkan/icd.d
      $SUDO tee /etc/vulkan/icd.d/nvidia_icd.json >/dev/null <<EOF
{
  "file_format_version": "1.0.0",
  "ICD": {
    "library_path": "${NV_LIB}",
    "api_version": "1.3.0"
  }
}
EOF
    fi
    if [ "$NV_LIB" = "libEGL_nvidia.so.0" ] && [ ! -f /usr/share/glvnd/egl_vendor.d/10_nvidia.json ]; then
      $SUDO mkdir -p /usr/share/glvnd/egl_vendor.d
      $SUDO tee /usr/share/glvnd/egl_vendor.d/10_nvidia.json >/dev/null <<'EOF'
{
  "file_format_version": "1.0.0",
  "ICD": {
    "library_path": "libEGL_nvidia.so.0"
  }
}
EOF
    fi
  fi
fi

DEVICES="$("$SPEECH_BIN" devices 2>&1 || true)"
echo "$DEVICES"
if ! has_speech_gpu; then
  cat <<'EOF'
WARNING: No Vulkan GPU device detected by `speech devices`!
Common cloud GPU / Kaggle / Colab fixes:
  1. Ensure container runs with NVIDIA_DRIVER_CAPABILITIES=all (includes graphics/vulkan ICD).
  2. Check /etc/vulkan/icd.d/nvidia_icd.json or /usr/share/vulkan/icd.d/nvidia_icd.json exists.
  3. On Ubuntu host with NVIDIA driver installed, try: apt-get install -y libnvidia-gl-<driver-major>
  4. Verify via: vulkaninfo --summary
EOF
fi

if [ -d /kaggle/working ]; then
  if [ -z "${SPEECH_MODEL_DIR:-}" ] || [[ "${SPEECH_MODEL_DIR}" == /kaggle/working* ]]; then
    cat <<'EOF'
WARNING: Running on Kaggle where /kaggle/working has a 20 GB cap.
  drama-3 Q4_K alone is 20.8 GB! Set:
    export SPEECH_MODEL_DIR=/tmp/models
  before pulling or running models (or mount a private Kaggle Dataset).
EOF
  fi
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
