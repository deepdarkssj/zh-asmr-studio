# 云端显卡部署指南（Drama-3 + Irodori v5 + ElevenLabs WebUI）

本指南帮助你在 RunPod、AutoDL、Vast.ai、Lambda、**Kaggle（T4 × 2）**、**Google Colab（A100 / L4 / T4）** 或任意 Ubuntu NVIDIA 云端 GPU 实例上部署本工作台。

## 1. 显卡选型与显存模式

`deploy/cloud-gpu/start-cloud.sh` 会优先通过 `speech devices --json`（回退 `nvidia-smi`）自动检测显存与卡数，并切换最佳部署模式（也可用 `--vram-mode` 手动指定，或用 `--dry-run` 预览命令）：

| 云端 GPU 规格                               | 推荐模式 | 服务分配                                                                                                    | 磁盘空间建议 | 预计体验                                                    |
| ------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------- |
| **Colab A100 (40/80 GB)** / RTX 5090 / H100 | `32g`    | `Drama-3` (~21.6 GiB) + `Irodori v5` (~1.9 GiB) + `Qwen3-ASR` (~1.1 GiB) 全放 GPU                           | >= 60 GB     | **最佳**：全 GPU 极速生成（RTFx ~2.6）                      |
| RTX 4090 / A10G / **Colab L4 (24 GB)**      | `24g`    | `Drama-3` 独享 GPU；若有第二张 GPU 则副卡跑 `Irodori v5` + `Qwen3-ASR`，否则自动放 CPU/RAM                  | >= 60 GB     | **防爆显存混合模式**：中文主力满速，舔耳走内存              |
| **Kaggle T4 × 2 (15 GB × 2)**               | `t4x2`   | `Drama-3` 绑 `Vulkan0`（约 25–27 层进显存 + 其余层自动卸载至 RAM）；`Irodori v5` + `Qwen3-ASR` 绑 `Vulkan1` | >= 40 GB     | **免费双卡最优解**：无需降级 `drama-3`，舔耳/质检满速走副卡 |
| **Colab T4** / RTX 4060 Ti (12–16 GB 单卡)  | `16g`    | `Drama-3` 绑 `Vulkan0` + RAM 混合卸载；`Irodori v5` + `Qwen3-ASR` 走 CPU/RAM                                | >= 40 GB     | **单卡可用**：不降级 `drama-3`，速度受 CPU 核数影响         |
| 无 GPU / 小显存 CPU 实例                    | `cpu`    | WebUI + ElevenLabs 云端 TTS + 可选 `irodori-cpu` 舔耳                                                       | >= 25 GB     | 零显卡成本快速体验                                          |

> **关键提醒**：`speech.cpp` 在 Linux NVIDIA 云主机上默认走 **Vulkan** 后端（而非 CUDA）。容器镜像需启用 `NVIDIA_DRIVER_CAPABILITIES=all` 并挂载/安装 `libvulkan1` 与 NVIDIA Vulkan ICD。`setup-cloud-gpu.sh` 已内置 Kaggle/Colab 缺失 `nvidia_icd.json` 时的自动检测与修复逻辑。

## 2. 方式一：Kaggle T4 × 2 & Google Colab（A100 / L4 / T4）Notebook 一键部署

仓库已内置通用 Notebook：[`deploy/notebooks/zh-asmr-studio-cloud.ipynb`](../deploy/notebooks/zh-asmr-studio-cloud.ipynb)（同一份 Notebook 同时兼容 Kaggle T4 × 2 与 Colab A100/L4/T4）。

1. **导入 Notebook**：下载并在 Kaggle 或 Google Colab 中上传打开 `deploy/notebooks/zh-asmr-studio-cloud.ipynb`。
2. **开启 GPU 与网络**：
   - **Kaggle**：右侧 Session Options 选择 **Accelerator: `GPU T4 x2`**、**Internet: `On`**；私有仓库请在 _Add-ons → Secrets_ 添加 `GH_TOKEN`（可选添加 `ELEVENLABS_API_KEY`）。
   - **Colab**：运行时选择 **`A100` / `L4` / `T4`**；私有仓库请在左侧 🔑 _Secrets_ 添加 `GH_TOKEN`（可勾选挂载 Google Drive 持久化 23 GB 模型）。
3. **按顺序运行 5 个单元格**：
   - 自动检测平台、克隆仓库、安装 Node.js 22 / `speech.cpp` / `irodori-cpu` 并修复 NVIDIA Vulkan ICD；
   - 自动拉取 `drama-3`、`irodori-tts-v5`、`qwen3-asr-0.6b`、`haas-ja-v1.5`；
   - 以 `--vram-mode auto` 启动服务并输出临时 HTTPS WebUI 链接（`trycloudflare.com`）；
   - 运行最后一个单元格可查看显存/日志，并将 `master.wav` 复制到 `/kaggle/working/` 或 Google Drive。

> **Kaggle 必看磁盘提示**：`/kaggle/working` 仅有 **20 GB** 上限，而 `drama-3` Q4_K 单文件为 **20.8 GB**。必须设置 `SPEECH_MODEL_DIR=/tmp/models`（Notebook 已自动设置），或将下好的 GGUF 上传为私有 Kaggle Dataset 挂载复用。

## 3. 方式二：裸机 / RunPod / AutoDL 一键脚本部署

```bash
git clone https://github.com/deepdarkssj/zh-asmr-studio.git
cd zh-asmr-studio

# 安装系统依赖、speech.cpp、irodori-cpu，自动校验/修复 Vulkan，并预拉取模型
# 若机器未预装 Node.js 22，可加 --ensure-node
bash deploy/cloud-gpu/setup-cloud-gpu.sh

# 安装 Node 依赖
pnpm install

# 启动完整工作台（auto 自动匹配 32g / 24g / t4x2 / 16g / cpu 模式）
bash deploy/cloud-gpu/start-cloud.sh --vram-mode auto
```

如果你只想用 ElevenLabs + 手动拉取模型，可加 `--skip-pull`：

```bash
bash deploy/cloud-gpu/setup-cloud-gpu.sh --skip-pull
```

## 4. 方式三：Docker Compose 部署

```bash
cp deploy/cloud-gpu/.env.example .env
# 按需在 .env 中填入 ELEVENLABS_API_KEY

docker compose -f deploy/cloud-gpu/docker-compose.yml up --build -d
docker compose -f deploy/cloud-gpu/docker-compose.yml logs -f
```

模型会持久化保存在 Docker Volume `model-cache`（挂载至容器 `/data/models`），重启实例不会重复下载 21 GB 权重。

## 5. 安全访问 WebUI（SSH 端口转发）

为避免将未鉴权的合成台直接暴露在公网，推荐在**自己电脑**使用 SSH 隧道转发 `3000` 端口：

```bash
ssh -L 3000:127.0.0.1:3000 -p <SSH端口> root@<云主机IP>
```

然后在本地浏览器打开 `http://127.0.0.1:3000`。

## 6. Vulkan 设备自检与常见排错

运行：

```bash
speech devices --json
vulkaninfo --summary
bash deploy/cloud-gpu/start-cloud.sh --vram-mode auto --dry-run
```

- 如果看不到 `Vulkan0`（或双卡看不到 `Vulkan1`）：
  1. 检查 `/etc/vulkan/icd.d/nvidia_icd.json` 或 `/usr/share/vulkan/icd.d/nvidia_icd.json` 是否存在；
  2. Docker 启动参数必须包含 `NVIDIA_DRIVER_CAPABILITIES=all`（或至少 `compute,utility,graphics`）；
  3. 裸机 Ubuntu 可安装与当前驱动版本匹配的 `libnvidia-gl-<主版本>`（`setup-cloud-gpu.sh` 会自动尝试修复）。
- 若需显式指定模式（例如强制 `t4x2` / `16g` / `24g` / `32g`）：

```bash
bash deploy/cloud-gpu/start-cloud.sh --vram-mode t4x2
```

## 7. 模型持久化目录

| 变量               | 默认路径                     | 说明                                                                                                       |
| ------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `SPEECH_MODEL_DIR` | `~/.cache/speech.cpp/models` | 存放 `drama-3` (20.8 GB)、`irodori-tts-v5` (1.66 GB)、`qwen3-asr-0.6b` (0.84 GB)、`haas-ja-v1.5` (0.68 GB) |
| `voices/drama3/`   | 仓库内                       | 放入 `.voice.gguf` 后，`start-cloud.sh` 启动时自动通过 `--add-voice` 注册                                  |
| `voices/irodori/`  | 仓库内                       | 同上，供 Irodori v5 舔耳声线复用                                                                           |
