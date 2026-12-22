#!/usr/bin/env bash
set -euo pipefail

# Supervisor script for Cloud GPU ASMR Studio.
# Starts Drama-3 (:8201), Irodori-TTS v5 (:8202), optional Qwen3-ASR (:8203), and WebUI (:3000).
# Modes:
#   auto (default): inspect discrete GPUs via `speech devices --json` (fallback: nvidia-smi)
#     - >= 30 GiB on GPU0 (Colab A100 40/80 GB, RTX 5090, H100) -> 32g
#     - >= 20 GiB on GPU0 (RTX 4090, A10G, Colab L4 24 GB)       -> 24g
#     - >= 2 GPUs with GPU0 >= 7.5 GiB & GPU1 >= 4 GiB (Kaggle T4 x2) -> t4x2
#     - >= 7.5 GiB single GPU (Colab T4, RTX 4060 Ti 16 GB, etc.) -> 16g
#     - else                                                      -> cpu
#   32g:  Drama-3 + Irodori v5 + Qwen3-ASR all on GPU
#   24g:  Drama-3 on GPU0; if GPU1 >= 4 GiB put Irodori v5 & ASR on GPU1, else on CPU/RAM
#   t4x2: Drama-3 on Vulkan0 (+ experts_on_cpu in RAM); Irodori v5 & Qwen3-ASR on Vulkan1
#   16g:  Drama-3 on Vulkan0 (+ experts_on_cpu in RAM); Irodori v5 & Qwen3-ASR on CPU/RAM
#   cpu:  WebUI + optional irodori-cpu (ElevenLabs cloud mode + local ear-licking SFX)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
cd "$REPO_ROOT"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

VRAM_MODE="${VRAM_MODE:-auto}"
HOST="${WEBUI_HOST:-0.0.0.0}"
PORT="${WEBUI_PORT:-3000}"
DRAMA_PORT="${DRAMA_PORT:-8201}"
IRODORI_PORT="${IRODORI_PORT:-8202}"
ASR_PORT="${ASR_PORT:-8203}"
ENABLE_ASR_SERVER="${ENABLE_ASR_SERVER:-1}"
DRAMA_DEVICE="${DRAMA_DEVICE:-}"
AUX_DEVICE="${AUX_DEVICE:-}"
DRAMA_THREADS="${DRAMA_THREADS:-}"
DRY_RUN=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --vram-mode)
      VRAM_MODE="${2:-auto}"
      shift 2
      ;;
    --host)
      HOST="${2:-0.0.0.0}"
      shift 2
      ;;
    --port)
      PORT="${2:-3000}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      echo "Usage: bash deploy/cloud-gpu/start-cloud.sh [--vram-mode auto|32g|24g|t4x2|16g|cpu] [--host 0.0.0.0] [--port 3000] [--dry-run]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

case "$VRAM_MODE" in
  auto|32g|24g|t4x2|16g|cpu) ;;
  *)
    echo "Invalid --vram-mode '${VRAM_MODE}'. Expected: auto|32g|24g|t4x2|16g|cpu" >&2
    exit 2
    ;;
esac

export PATH="${HOME}/.local/bin:${PATH}"

GPU_COUNT=0
GPU0_NAME=""
GPU0_MIB=0
GPU1_NAME=""
GPU1_MIB=0
DETECT_SOURCE="none"

detect_gpus() {
  local parsed=""
  if command -v speech >/dev/null 2>&1 && command -v node >/dev/null 2>&1; then
    local raw_json=""
    raw_json="$(speech devices --json 2>/dev/null || true)"
    if [ -n "$raw_json" ]; then
      parsed="$(RAW_JSON="$raw_json" node -e '
        try {
          const data = JSON.parse(process.env.RAW_JSON || "{}");
          const gpus = (Array.isArray(data.devices) ? data.devices : [])
            .filter((d) => d && d.kind === "gpu")
            .sort((a, b) => Number(b.memory_total || 0) - Number(a.memory_total || 0));
          const toMib = (b) => Math.floor(Number(b || 0) / (1024 * 1024));
          const g0 = gpus[0] || {};
          const g1 = gpus[1] || {};
          console.log([gpus.length, g0.name || "-", toMib(g0.memory_total), g1.name || "-", toMib(g1.memory_total)].join("\t"));
        } catch {
          process.exit(1);
        }
      ' 2>/dev/null || true)"
    fi
  fi

  if [ -n "$parsed" ]; then
    IFS=$'\t' read -r GPU_COUNT GPU0_NAME GPU0_MIB GPU1_NAME GPU1_MIB <<< "$parsed"
    [ "$GPU0_NAME" = "-" ] && GPU0_NAME=""
    [ "$GPU1_NAME" = "-" ] && GPU1_NAME=""
    GPU0_MIB="${GPU0_MIB:-0}"
    GPU1_MIB="${GPU1_MIB:-0}"
    if [ "${GPU_COUNT:-0}" -gt 0 ]; then
      DETECT_SOURCE="speech-vulkan"
      return 0
    fi
  fi

  if command -v nvidia-smi >/dev/null 2>&1; then
    local smi_lines
    smi_lines="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | tr -d ' ' | grep -E '^[0-9]+$' | sort -rn || true)"
    if [ -n "$smi_lines" ]; then
      GPU_COUNT="$(echo "$smi_lines" | wc -l | tr -d '[:space:]')"
      GPU0_MIB="$(echo "$smi_lines" | sed -n '1p')"
      GPU1_MIB="$(echo "$smi_lines" | sed -n '2p')"
      GPU1_MIB="${GPU1_MIB:-0}"
      GPU0_NAME="Vulkan0"
      [ "${GPU_COUNT:-0}" -ge 2 ] && GPU1_NAME="Vulkan1"
      DETECT_SOURCE="nvidia-smi"
      if command -v speech >/dev/null 2>&1; then
        echo "WARNING: nvidia-smi detected ${GPU_COUNT} GPU(s), but 'speech devices --json' reported 0 Vulkan GPUs." >&2
        echo "  On Kaggle/Colab/Docker, ensure libvulkan1 + NVIDIA Vulkan ICD are configured (see setup-cloud-gpu.sh)." >&2
      fi
    fi
  fi
}

detect_gpus

if [ "$VRAM_MODE" = "auto" ]; then
  if [ "${GPU0_MIB:-0}" -ge 30000 ]; then
    VRAM_MODE="32g"
  elif [ "${GPU0_MIB:-0}" -ge 20000 ]; then
    VRAM_MODE="24g"
  elif [ "${GPU_COUNT:-0}" -ge 2 ] && [ "${GPU0_MIB:-0}" -ge 7500 ] && [ "${GPU1_MIB:-0}" -ge 4000 ]; then
    VRAM_MODE="t4x2"
  elif [ "${GPU0_MIB:-0}" -ge 7500 ]; then
    VRAM_MODE="16g"
  else
    VRAM_MODE="cpu"
  fi
  echo "Detected ${GPU_COUNT} GPU(s) via ${DETECT_SOURCE} (GPU0=${GPU0_MIB} MiB, GPU1=${GPU1_MIB} MiB) -> mode '${VRAM_MODE}'"
else
  echo "Using explicit mode '${VRAM_MODE}' (detected ${GPU_COUNT} GPU(s) via ${DETECT_SOURCE}: GPU0=${GPU0_MIB} MiB, GPU1=${GPU1_MIB} MiB)"
fi

if [ -d /kaggle/working ]; then
  if [ -z "${SPEECH_MODEL_DIR:-}" ] || [[ "${SPEECH_MODEL_DIR}" == /kaggle/working* ]]; then
    echo "WARNING: Kaggle /kaggle/working has a 20 GB limit while drama-3 Q4_K is 20.8 GB." >&2
    echo "  Recommend setting: export SPEECH_MODEL_DIR=/tmp/models" >&2
  fi
fi

# Resolve per-service device assignments without altering existing single-GPU defaults.
RESOLVED_DRAMA_DEV="${DRAMA_DEVICE:-$GPU0_NAME}"
RESOLVED_AUX_DEV="$AUX_DEVICE"
if [ -z "$RESOLVED_AUX_DEV" ]; then
  if [ "$VRAM_MODE" = "t4x2" ]; then
    RESOLVED_DRAMA_DEV="${RESOLVED_DRAMA_DEV:-Vulkan0}"
    RESOLVED_AUX_DEV="${GPU1_NAME:-Vulkan1}"
  elif [ "$VRAM_MODE" = "16g" ]; then
    RESOLVED_DRAMA_DEV="${RESOLVED_DRAMA_DEV:-Vulkan0}"
    RESOLVED_AUX_DEV="cpu"
  elif [ "$VRAM_MODE" = "24g" ]; then
    if [ "${GPU_COUNT:-0}" -ge 2 ] && [ "${GPU1_MIB:-0}" -ge 4000 ]; then
      RESOLVED_AUX_DEV="${GPU1_NAME:-Vulkan1}"
    else
      RESOLVED_AUX_DEV="cpu"
    fi
  elif [ "$VRAM_MODE" = "32g" ]; then
    if [ "${GPU_COUNT:-0}" -ge 2 ] && [ "${GPU1_MIB:-0}" -ge 4000 ]; then
      RESOLVED_AUX_DEV="${GPU1_NAME:-Vulkan1}"
    else
      RESOLVED_AUX_DEV="$RESOLVED_DRAMA_DEV"
    fi
  else
    RESOLVED_AUX_DEV="cpu"
  fi
fi

PIDS=()
cleanup() {
  if [ "$DRY_RUN" -eq 1 ]; then
    return 0
  fi
  echo "Shutting down ASMR Studio services..."
  for pid in "${PIDS[@]:-}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

collect_voice_flags() {
  local dir="$1"
  local -n out_arr="$2"
  out_arr=()
  if [ -d "$dir" ]; then
    while IFS= read -r -d '' file; do
      local base
      base="$(basename "$file" .voice.gguf)"
      out_arr+=(--add-voice "${base}=${file}")
    done < <(find "$dir" -maxdepth 2 -name '*.voice.gguf' -print0 | sort -z)
  fi
}

wait_for_http() {
  local name="$1"
  local url="$2"
  local max_wait="${3:-120}"
  local elapsed=0
  while [ "$elapsed" -lt "$max_wait" ]; do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "  [ready] ${name} (${url})"
      return 0
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  echo "  [warn] ${name} did not respond within ${max_wait}s; continuing..."
  return 0
}

launch_cmd() {
  local label="$1"
  shift
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "  [dry-run] ${label}: $*"
  else
    echo "Starting ${label}..."
    "$@" &
    PIDS+=("$!")
  fi
}

DRAMA_VOICES=()
IRODORI_VOICES=()
collect_voice_flags "${REPO_ROOT}/voices/drama3" DRAMA_VOICES
collect_voice_flags "${REPO_ROOT}/voices/irodori" IRODORI_VOICES

DRAMA_SERVER_URL=""
IRODORI_SERVER_URL=""
ASR_SERVER_URL=""

if [ "$VRAM_MODE" = "32g" ] || [ "$VRAM_MODE" = "24g" ] || [ "$VRAM_MODE" = "t4x2" ] || [ "$VRAM_MODE" = "16g" ]; then
  if [ "$DRY_RUN" -eq 1 ] || command -v speech >/dev/null 2>&1; then
    DRAMA_ARGS=(serve "${DRAMA_MODEL:-drama-3}" --port "$DRAMA_PORT")
    [ -n "$RESOLVED_DRAMA_DEV" ] && DRAMA_ARGS+=(--device "$RESOLVED_DRAMA_DEV")
    [ -n "$DRAMA_THREADS" ] && DRAMA_ARGS+=(--threads "$DRAMA_THREADS")
    if [ "${#DRAMA_VOICES[@]}" -gt 0 ]; then
      DRAMA_ARGS+=("${DRAMA_VOICES[@]}")
    fi
    if [ "$VRAM_MODE" = "t4x2" ] || [ "$VRAM_MODE" = "16g" ]; then
      echo "Note: '${VRAM_MODE}' keeps Drama-3's fitting expert layers on ${RESOLVED_DRAMA_DEV} and spills the rest to RAM (experts_on_cpu=true)."
    fi
    launch_cmd "Drama-3 (127.0.0.1:${DRAMA_PORT}, device=${RESOLVED_DRAMA_DEV:-auto})" speech "${DRAMA_ARGS[@]}"
    DRAMA_SERVER_URL="http://127.0.0.1:${DRAMA_PORT}"

    if [ "$RESOLVED_AUX_DEV" = "cpu" ]; then
      if [ "$DRY_RUN" -eq 1 ] || command -v irodori-cpu >/dev/null 2>&1; then
        IRODORI_ARGS=(serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT")
        if [ "${#IRODORI_VOICES[@]}" -gt 0 ]; then
          IRODORI_ARGS+=("${IRODORI_VOICES[@]}")
        fi
        launch_cmd "Irodori-TTS v5 on CPU/RAM via irodori-cpu (127.0.0.1:${IRODORI_PORT})" irodori-cpu "${IRODORI_ARGS[@]}"
      else
        IRODORI_ARGS=(serve "${IRODORI_MODEL:-irodori-tts-v5}" --device cpu --port "$IRODORI_PORT")
        if [ "${#IRODORI_VOICES[@]}" -gt 0 ]; then
          IRODORI_ARGS+=("${IRODORI_VOICES[@]}")
        fi
        launch_cmd "Irodori-TTS v5 on CPU/RAM via speech (127.0.0.1:${IRODORI_PORT})" speech "${IRODORI_ARGS[@]}"
      fi
      IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
      if [ "$ENABLE_ASR_SERVER" = "1" ]; then
        launch_cmd "Qwen3-ASR 0.6B on CPU/RAM (127.0.0.1:${ASR_PORT})" speech serve "${ASR_MODEL:-qwen3-asr-0.6b}" --device cpu --port "$ASR_PORT"
        ASR_SERVER_URL="http://127.0.0.1:${ASR_PORT}"
      fi
    else
      IRODORI_ARGS=(serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT")
      [ -n "$RESOLVED_AUX_DEV" ] && IRODORI_ARGS+=(--device "$RESOLVED_AUX_DEV")
      if [ "${#IRODORI_VOICES[@]}" -gt 0 ]; then
        IRODORI_ARGS+=("${IRODORI_VOICES[@]}")
      fi
      launch_cmd "Irodori-TTS v5 on GPU (127.0.0.1:${IRODORI_PORT}, device=${RESOLVED_AUX_DEV:-auto})" speech "${IRODORI_ARGS[@]}"
      IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
      if [ "$ENABLE_ASR_SERVER" = "1" ]; then
        ASR_ARGS=(serve "${ASR_MODEL:-qwen3-asr-0.6b}" --port "$ASR_PORT")
        [ -n "$RESOLVED_AUX_DEV" ] && ASR_ARGS+=(--device "$RESOLVED_AUX_DEV")
        launch_cmd "Qwen3-ASR 0.6B on GPU (127.0.0.1:${ASR_PORT}, device=${RESOLVED_AUX_DEV:-auto})" speech "${ASR_ARGS[@]}"
        ASR_SERVER_URL="http://127.0.0.1:${ASR_PORT}"
      fi
    fi
  else
    echo "Warning: 'speech' binary not found. Starting WebUI only."
  fi
elif [ "$VRAM_MODE" = "cpu" ]; then
  if [ "$DRY_RUN" -eq 1 ] || command -v irodori-cpu >/dev/null 2>&1; then
    IRODORI_ARGS=(serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT")
    if [ "${#IRODORI_VOICES[@]}" -gt 0 ]; then
      IRODORI_ARGS+=("${IRODORI_VOICES[@]}")
    fi
    launch_cmd "irodori-cpu server (127.0.0.1:${IRODORI_PORT})" irodori-cpu "${IRODORI_ARGS[@]}"
    IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
  fi
fi

WEBUI_ARGS=(--host "$HOST" --port "$PORT")
[ -n "$DRAMA_SERVER_URL" ] && WEBUI_ARGS+=(--drama-server "$DRAMA_SERVER_URL")
[ -n "$IRODORI_SERVER_URL" ] && WEBUI_ARGS+=(--irodori-server "$IRODORI_SERVER_URL")
[ -n "$ASR_SERVER_URL" ] && WEBUI_ARGS+=(--asr-server "$ASR_SERVER_URL")

if [ "$DRY_RUN" -eq 1 ]; then
  echo "  [dry-run] WebUI (http://${HOST}:${PORT}): node ${REPO_ROOT}/scripts/webui-server.mjs ${WEBUI_ARGS[*]}"
  exit 0
fi

[ -n "$DRAMA_SERVER_URL" ] && wait_for_http "Drama-3" "${DRAMA_SERVER_URL}/v1/models" 240
[ -n "$IRODORI_SERVER_URL" ] && wait_for_http "Irodori v5" "${IRODORI_SERVER_URL}/v1/models" 90
[ -n "$ASR_SERVER_URL" ] && wait_for_http "Qwen3-ASR" "${ASR_SERVER_URL}/v1/models" 90

echo "Starting ASMR Studio WebUI at http://${HOST}:${PORT}..."
node "${REPO_ROOT}/scripts/webui-server.mjs" "${WEBUI_ARGS[@]}" &
WEBUI_PID="$!"
PIDS+=("$WEBUI_PID")

wait "$WEBUI_PID"
