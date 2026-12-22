#!/usr/bin/env bash
set -euo pipefail

# Supervisor script for Cloud GPU ASMR Studio.
# Starts Drama-3 (:8201), Irodori-TTS v5 (:8202), optional Qwen3-ASR (:8203), and WebUI (:3000).
# Modes:
#   auto (default): detect GPU VRAM via nvidia-smi (>=30 GiB -> 32g, >=20 GiB -> 24g, else cpu)
#   32g: Drama-3 + Irodori v5 + Qwen3-ASR via speech.cpp on GPU
#   24g: OOM-safe hybrid for RTX 4090 / A10 / L4 (Drama-3 on GPU; Irodori v5 & Qwen3-ASR on CPU/RAM)
#   cpu: WebUI + optional irodori-cpu (for ElevenLabs cloud mode + local ear-licking SFX)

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
    -h|--help)
      echo "Usage: bash deploy/cloud-gpu/start-cloud.sh [--vram-mode auto|32g|24g|cpu] [--host 0.0.0.0] [--port 3000]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

export PATH="${HOME}/.local/bin:${PATH}"

if [ "$VRAM_MODE" = "auto" ]; then
  if command -v nvidia-smi >/dev/null 2>&1; then
    VRAM_MIB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n 1 | tr -d '[:space:]' || echo 0)"
    if [ "${VRAM_MIB:-0}" -ge 30000 ]; then
      VRAM_MODE="32g"
    elif [ "${VRAM_MIB:-0}" -ge 20000 ]; then
      VRAM_MODE="24g"
    else
      VRAM_MODE="cpu"
    fi
    echo "Detected GPU VRAM: ${VRAM_MIB:-0} MiB -> using mode '${VRAM_MODE}'"
  else
    VRAM_MODE="cpu"
    echo "No NVIDIA GPU detected -> using mode 'cpu'"
  fi
fi

PIDS=()
cleanup() {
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

DRAMA_VOICES=()
IRODORI_VOICES=()
collect_voice_flags "${REPO_ROOT}/voices/drama3" DRAMA_VOICES
collect_voice_flags "${REPO_ROOT}/voices/irodori" IRODORI_VOICES

DRAMA_SERVER_URL=""
IRODORI_SERVER_URL=""
ASR_SERVER_URL=""

if [ "$VRAM_MODE" = "32g" ] || [ "$VRAM_MODE" = "24g" ]; then
  if command -v speech >/dev/null 2>&1; then
    echo "Starting Drama-3 server on 127.0.0.1:${DRAMA_PORT}..."
    speech serve "${DRAMA_MODEL:-drama-3}" --port "$DRAMA_PORT" ${DRAMA_VOICES[@]+"${DRAMA_VOICES[@]}"} &
    PIDS+=("$!")
    DRAMA_SERVER_URL="http://127.0.0.1:${DRAMA_PORT}"

    if [ "$VRAM_MODE" = "32g" ]; then
      echo "Starting Irodori-TTS v5 server on GPU (127.0.0.1:${IRODORI_PORT})..."
      speech serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT" ${IRODORI_VOICES[@]+"${IRODORI_VOICES[@]}"} &
      PIDS+=("$!")
      IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
      if [ "$ENABLE_ASR_SERVER" = "1" ]; then
        echo "Starting Qwen3-ASR 0.6B server on 127.0.0.1:${ASR_PORT}..."
        speech serve "${ASR_MODEL:-qwen3-asr-0.6b}" --port "$ASR_PORT" &
        PIDS+=("$!")
        ASR_SERVER_URL="http://127.0.0.1:${ASR_PORT}"
      fi
    else
      echo "Starting Irodori-TTS v5 server on CPU/RAM (OOM-safe 24 GB mode, 127.0.0.1:${IRODORI_PORT})..."
      if command -v irodori-cpu >/dev/null 2>&1; then
        irodori-cpu serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT" ${IRODORI_VOICES[@]+"${IRODORI_VOICES[@]}"} &
      else
        speech serve "${IRODORI_MODEL:-irodori-tts-v5}" --device cpu --port "$IRODORI_PORT" ${IRODORI_VOICES[@]+"${IRODORI_VOICES[@]}"} &
      fi
      PIDS+=("$!")
      IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
      if [ "$ENABLE_ASR_SERVER" = "1" ]; then
        echo "Starting Qwen3-ASR 0.6B server on CPU/RAM (127.0.0.1:${ASR_PORT})..."
        speech serve "${ASR_MODEL:-qwen3-asr-0.6b}" --device cpu --port "$ASR_PORT" &
        PIDS+=("$!")
        ASR_SERVER_URL="http://127.0.0.1:${ASR_PORT}"
      fi
    fi
  else
    echo "Warning: 'speech' binary not found. Starting WebUI only."
  fi
elif [ "$VRAM_MODE" = "cpu" ]; then
  if command -v irodori-cpu >/dev/null 2>&1; then
    echo "Starting irodori-cpu server on 127.0.0.1:${IRODORI_PORT}..."
    irodori-cpu serve "${IRODORI_MODEL:-irodori-tts-v5}" --port "$IRODORI_PORT" ${IRODORI_VOICES[@]+"${IRODORI_VOICES[@]}"} &
    PIDS+=("$!")
    IRODORI_SERVER_URL="http://127.0.0.1:${IRODORI_PORT}"
  fi
fi

[ -n "$DRAMA_SERVER_URL" ] && wait_for_http "Drama-3" "${DRAMA_SERVER_URL}/v1/models" 180
[ -n "$IRODORI_SERVER_URL" ] && wait_for_http "Irodori v5" "${IRODORI_SERVER_URL}/v1/models" 90
[ -n "$ASR_SERVER_URL" ] && wait_for_http "Qwen3-ASR" "${ASR_SERVER_URL}/v1/models" 90

WEBUI_ARGS=(--host "$HOST" --port "$PORT")
[ -n "$DRAMA_SERVER_URL" ] && WEBUI_ARGS+=(--drama-server "$DRAMA_SERVER_URL")
[ -n "$IRODORI_SERVER_URL" ] && WEBUI_ARGS+=(--irodori-server "$IRODORI_SERVER_URL")
[ -n "$ASR_SERVER_URL" ] && WEBUI_ARGS+=(--asr-server "$ASR_SERVER_URL")

echo "Starting ASMR Studio WebUI at http://${HOST}:${PORT}..."
node "${REPO_ROOT}/scripts/webui-server.mjs" "${WEBUI_ARGS[@]}" &
WEBUI_PID="$!"
PIDS+=("$WEBUI_PID")

wait "$WEBUI_PID"
