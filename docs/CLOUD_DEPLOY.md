# 云端显卡部署指南（Drama-3 + Irodori v5 + ElevenLabs WebUI）

本指南帮助你在 RunPod、AutoDL、Vast.ai、Lambda 或任意 Ubuntu 24.04 NVIDIA 云端 GPU 实例上部署本工作台。

## 1. 显卡选型与显存模式

`deploy/cloud-gpu/start-cloud.sh` 会通过 `nvidia-smi` 自动检测显存并切换部署模式：

| 云端 GPU 规格                             | 推荐模式 | 服务分配                                                                           | 磁盘空间建议 | 预计体验                                       |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------------- | ------------ | ---------------------------------------------- |
| RTX 5090 (32 GB) / A100 (40/80 GB) / H100 | `32g`    | Drama-3 (GPU ~21.6 GiB) + Irodori v5 (GPU ~1.9 GiB) + Qwen3-ASR (GPU ~1.1 GiB)     | >= 60 GB     | **最佳**：全 GPU 极速生成                      |
| RTX 4090 / A10G / L4 (24 GB)              | `24g`    | Drama-3 (GPU ~21.6 GiB) + Irodori v5 (CPU/RAM `irodori-cpu`) + Qwen3-ASR (CPU/RAM) | >= 60 GB     | **防爆显存混合模式**：中文主力满速，舔耳走内存 |
| 无 GPU / 小显存 CPU 实例                  | `cpu`    | WebUI + ElevenLabs 云端 TTS + 可选 `irodori-cpu` 舔耳                              | >= 25 GB     | 零显卡成本快速体验                             |

> **关键提醒**：`speech.cpp` 在 Linux NVIDIA 云主机上默认走 **Vulkan** 后端（而非 CUDA）。容器镜像需启用 `NVIDIA_DRIVER_CAPABILITIES=all` 并挂载/安装 `libvulkan1` 与 NVIDIA Vulkan ICD。

## 2. 方式一：裸机 / RunPod / AutoDL 一键脚本部署

```bash
git clone https://github.com/deepdarkssj/zh-asmr-studio.git
cd zh-asmr-studio

# 安装系统依赖、speech.cpp、irodori-cpu，校验 Vulkan，并预拉取模型
bash deploy/cloud-gpu/setup-cloud-gpu.sh

# 安装 Node 依赖
pnpm install

# 启动完整工作台（auto 自动匹配 32g / 24g / cpu 模式）
bash deploy/cloud-gpu/start-cloud.sh --vram-mode auto
```

如果你只想用 ElevenLabs + 手动拉取模型，可加 `--skip-pull`：

```bash
bash deploy/cloud-gpu/setup-cloud-gpu.sh --skip-pull
```

## 3. 方式二：Docker Compose 部署

```bash
cp deploy/cloud-gpu/.env.example .env
# 按需在 .env 中填入 ELEVENLABS_API_KEY

docker compose -f deploy/cloud-gpu/docker-compose.yml up --build -d
docker compose -f deploy/cloud-gpu/docker-compose.yml logs -f
```

模型会持久化保存在 Docker Volume `model-cache`（挂载至容器 `/data/models`），重启实例不会重复下载 21 GB 权重。

## 4. 安全访问 WebUI（SSH 端口转发）

为避免将未鉴权的合成台直接暴露在公网，推荐在**自己电脑**使用 SSH 隧道转发 `3000` 端口：

```bash
ssh -L 3000:127.0.0.1:3000 -p <SSH端口> root@<云主机IP>
```

然后在本地浏览器打开 `http://127.0.0.1:3000`。

## 5. Vulkan 设备自检与常见排错

运行：

```bash
speech devices
vulkaninfo --summary
```

- 如果看不到 `Vulkan0`（NVIDIA GPU）：
  1. 检查 `/usr/share/vulkan/icd.d/nvidia_icd.json` 是否存在；
  2. Docker 启动参数必须包含 `NVIDIA_DRIVER_CAPABILITIES=all`（或至少 `compute,utility,graphics`）；
  3. 裸机 Ubuntu 可安装与当前驱动版本匹配的 `libnvidia-gl-<主版本>`。
- 若使用 `24g` 模式仍出现显存紧张，请显式指定：

```bash
bash deploy/cloud-gpu/start-cloud.sh --vram-mode 24g
```

## 6. 模型持久化目录

| 变量               | 默认路径                     | 说明                                                                                                       |
| ------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `SPEECH_MODEL_DIR` | `~/.cache/speech.cpp/models` | 存放 `drama-3` (20.8 GB)、`irodori-tts-v5` (1.66 GB)、`qwen3-asr-0.6b` (0.84 GB)、`haas-ja-v1.5` (0.68 GB) |
| `voices/drama3/`   | 仓库内                       | 放入 `.voice.gguf` 后，`start-cloud.sh` 启动时自动通过 `--add-voice` 注册                                  |
| `voices/irodori/`  | 仓库内                       | 同上，供 Irodori v5 舔耳声线复用                                                                           |
