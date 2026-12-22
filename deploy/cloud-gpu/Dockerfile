FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
ENV NVIDIA_DRIVER_CAPABILITIES=all
ENV SPEECH_MODEL_DIR=/data/models
ENV PATH="/root/.local/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    ffmpeg \
    libvulkan1 \
    vulkan-tools \
    jq \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js 22 LTS & pnpm
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack prepare pnpm@12.14.0 --activate

# Install speech.cpp (Linux Vulkan build when libvulkan.so.1 is present) and irodori-cpu (for 24 GB VRAM OOM-safe hybrid mode)
RUN f=$(mktemp) && curl -fsSL -o "$f" https://raw.githubusercontent.com/nyosegawa/speech.cpp/main/install.sh \
    && sh "$f" --no-modify-path && rm -f "$f" \
    && g=$(mktemp) && curl -fsSL -o "$g" https://raw.githubusercontent.com/nyosegawa/irodori-cpu/v0.2.0/install.sh \
    && sh "$g" --version 0.2.0 --no-modify-path && rm -f "$g"

WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && chmod +x deploy/cloud-gpu/*.sh

RUN mkdir -p /data/models /app/voices/drama3 /app/voices/irodori /app/work/studio

EXPOSE 3000 8201 8202 8203

ENTRYPOINT ["bash", "deploy/cloud-gpu/start-cloud.sh"]
