# 耳畔工坊（zh-asmr-studio）

[中文操作指引](docs/GUIDE.md) · [云端显卡部署](docs/CLOUD_DEPLOY.md) · [Agent Skill 契约](SKILL.md) · [上游日文说明](README.ja.md)

**三引擎混合 ASMR 生产与双耳母带工作台**：在云端 NVIDIA 显卡上运行 **Fish Audio `drama-3`**（中文贴耳低语），联动 **`irodori-tts-v5`**（纯非人声舔耳/口腔音 SFX），同时兼容 **ElevenLabs** 云端 TTS，并内置零依赖 **WebUI 制作台** 与双耳立体声混音母带流水线。

> 本仓库基于上游 [`shino369/japanese-tts-asmr`](https://github.com/shino369/japanese-tts-asmr)（`origin` 指向 `deepdarkssj/zh-asmr-studio`，`upstream` 保留上游地址）深度扩展改造，**完整保留全部原有日语 CLI 工作流、脚本参数与单元测试兼容性**。

## 相对上游的核心改动总览

如果你脱离原始对话重新打开本仓库，可以直接通过下表了解相比 `shino369/japanese-tts-asmr` 新增与改造的全部内容：

| 模块                                  | 新增 / 改造点                                                                                                                                                                                                                                                 | 关键文件                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **中文 `drama-3` + `qwen3-asr` 链路** | 新增中文标签清洗、繁转简、数字规范化与语言自动识别；支持 `--lang zh`、默认 `qwen3-asr-0.6b` 中文质检与 HTTP `/v1/audio/transcriptions` 接口；`make-voice.mjs` 支持中文自动转写并拦截不支持的 `qwen3-tts` 音色文件创建                                         | [`scripts/lib/text-norm.mjs`](scripts/lib/text-norm.mjs)、[`scripts/audit-take.mjs`](scripts/audit-take.mjs)、[`scripts/make-voice.mjs`](scripts/make-voice.mjs) |
| **Irodori-TTS v5 舔耳与防漏读**       | 保留 `irodori-tts-v5`（48 kHz）纯非人声舔耳/湿音 SFX 与实测配方预设，搭配 `haas-ja-v1.5 --nonverbal` 防日语词汇泄露质检；`tail_check` 仅默认对 `irodori` 开启，避免误伤 `drama-3` / `elevenlabs` 长停顿                                                       | [`scripts/lib/engines.mjs`](scripts/lib/engines.mjs)、[`scripts/batch-tts.mjs`](scripts/batch-tts.mjs)                                                           |
| **ElevenLabs 云端 TTS 兼容**          | 零依赖 Node REST 客户端，兼容 `eleven_v4` / `eleven_v4_turbo` / `eleven_v3` / `eleven_multilingual_v2` / `eleven_flash_v2_5`；自动过滤 `eleven_v4*` 不支持参数；`auto` 模式按订阅档位自动降级 `pcm_44100` → `pcm_24000` → `mp3_44100_128`；API Key 全链路脱敏 | [`scripts/lib/elevenlabs.mjs`](scripts/lib/elevenlabs.mjs)、[`scripts/batch-tts.mjs`](scripts/batch-tts.mjs)                                                     |
| **双耳立体声母带混音**                | 扩展 WAV 编解码与时间线混音器，新增 `sample_rate: "auto"`、`channels: 1\|2`、每片段等功率 `pan` / `pan_end` 跨耳平滑移动，以及循环环境底噪轨 `bed`（带输出覆盖保护）                                                                                          | [`scripts/lib/wav.mjs`](scripts/lib/wav.mjs)、[`scripts/assemble-asmr.mjs`](scripts/assemble-asmr.mjs)                                                           |
| **零依赖「耳畔工坊」WebUI**           | 新增原生 Node HTTP 服务与暖曜黑 + 香槟琥珀 4 标签工作台（`脚本创作室` / `音色工坊` / `母带混音台` / `操作指引`），支持波形预览、双耳声像滑块、快捷标签/配方插入、ElevenLabs 音色下拉与自定义 `voice_id` 双向联动、批量进度轮询与安全路径校验                  | [`scripts/webui-server.mjs`](scripts/webui-server.mjs)、[`webui/`](webui/)                                                                                       |
| **云端显卡部署套件与中文文档**        | 提供 Dockerfile、docker-compose、环境变量模板与一键安装/启动脚本，按 `nvidia-smi` 自动切换 `32g` 全 GPU / `24g` 防爆显存混合 / `cpu` 零显存模式；配套中文操作指引、云端部署文档与 4 个中文/混合示例脚本                                                       | [`deploy/cloud-gpu/`](deploy/cloud-gpu/)、[`docs/`](docs/)、[`examples/`](examples/)                                                                             |
| **运行时与测试门禁**                  | `engines.node` 放宽至 `>=22`（无新增运行时 npm 依赖）；补充 4 个新测试文件并扩充全部原有测试，保持 Prettier 检查通过且 4 项 V8 覆盖率均 `>= 95%`                                                                                                              | [`package.json`](package.json)、[`scripts/__tests__/`](scripts/__tests__/)                                                                                       |

## 仓库结构与关键文件索引

```text
zh-asmr-studio/
├── webui/                       # 零依赖前端工作台（index.html / styles.css / app.js）
├── scripts/
│   ├── webui-server.mjs         # WebUI HTTP 服务与 REST API（密钥脱敏、安全路径隔离）
│   ├── batch-tts.mjs            # 多引擎混合批量合成（--drama-server / --irodori-server / --asr-server / ElevenLabs）
│   ├── audit-take.mjs           # 音频质检（削波/静音/尾截断 + qwen3-asr 中文 / haas-ja-v1.5 非人声防漏读）
│   ├── make-voice.mjs           # UTF-8 安全音色构建器（支持 --lang zh --auto-transcript）
│   ├── assemble-asmr.mjs        # 双耳立体声母带拼接器（channels: 1|2 / pan / pan_end / ambient bed）
│   ├── lib/
│   │   ├── engines.mjs          # 三引擎路由、默认端口与 ASMR 标签/舔耳配方预设
│   │   ├── text-norm.mjs        # 中/日文文本清洗、繁转简、数字规范化与语种识别
│   │   ├── elevenlabs.mjs       # ElevenLabs REST 客户端与输出格式自动降级
│   │   ├── wav.mjs              # PCM/WAV 解析、立体声编码、等功率声像与循环底噪混音
│   │   └── cli.mjs              # 公共参数解析与 UTF-8 安全子进程封装
│   └── __tests__/               # 10 个 Vitest 测试文件（80 用例，4 项覆盖率 >= 95%）
├── deploy/
│   ├── cloud-gpu/               # 云端显卡部署套件（setup-cloud-gpu.sh / start-cloud.sh / Dockerfile / compose / .env.example）
│   └── notebooks/               # Kaggle T4 × 2 & Google Colab（A100/L4/T4）一键启动 Notebook
├── examples/
│   ├── zh-hybrid-asmr.json      # Drama-3 中文 + Irodori 舔耳 + ElevenLabs 混合示例
│   ├── zh-drama3-asmr.json      # 纯 Drama-3 中文耳语示例
│   ├── zh-elevenlabs-asmr.json  # 纯 ElevenLabs 中文耳语示例
│   ├── zh-timeline-binaural.json# 双耳立体声时间线示例（含 pan_end 与环境底噪）
│   ├── whisper-asmr.json        # 上游保留：日语耳语示例
│   └── timeline.json            # 上游保留：日语单声道时间线示例
├── docs/
│   ├── GUIDE.md                 # 中文操作与提示词指引（标签、配方、排错）
│   └── CLOUD_DEPLOY.md          # 云端显卡部署指南（RunPod / AutoDL / Vast.ai / Kaggle / Colab）
├── SKILL.md                     # Agent Skill 契约与底层运行时参考
├── references/                  # 上游模型与 ASMR 调优参考文档
└── README.ja.md                 # 上游日文原始说明
```

## 三引擎分工与显存模式

| 引擎                     | 采样率        | 擅长场景                                                 | 推荐运行位置                                                          |
| ------------------------ | ------------- | -------------------------------------------------------- | --------------------------------------------------------------------- |
| **Fish Audio `drama-3`** | 44.1 kHz      | 中文贴耳低语、角色扮演、长停顿情绪表达与参考音色克隆     | 云端 GPU（Q4_K 约 21.6 GiB；小于 20 GB 单卡自动卸载部分专家层至 RAM） |
| **`irodori-tts-v5`**     | 48 kHz        | 非人声舔耳、湿音、轻啜等口腔音 SFX（配合 `--nonverbal`） | 大显存或双卡放副卡 GPU（约 1.9 GiB）；单张 16/24 GB 卡自动切 CPU/RAM  |
| **ElevenLabs**           | 44.1 / 24 kHz | 免显存快速中文耳语、音色库即开即用与混合补句             | 云端 API（按订阅档位自动降级输出格式）                                |

`deploy/cloud-gpu/start-cloud.sh` 会优先通过 `speech devices --json`（回退 `nvidia-smi`）选择最安全模式：

- **`32g` 模式**（显存 ≥ 30 GiB，如 **Colab A100 40/80 GB** / RTX 5090 / H100）：`Drama-3` + `Irodori v5` + `Qwen3-ASR` 全部跑 GPU。
- **`24g` 模式**（显存 20–29 GiB，如 RTX 4090 / A10 / **Colab L4 24 GB**）：`Drama-3` 独享 GPU，`Irodori v5` 与 `Qwen3-ASR` 放副卡（若双卡）或自动切 CPU/RAM 防 OOM。
- **`t4x2` 模式**（双卡 ≥ 7.5 GiB，如 **Kaggle T4 × 2**）：无需降级 `drama-3`！`Drama-3` 绑 `Vulkan0`（约 25–27 层进显存 + 其余专家层卸载至 RAM），`Irodori v5` 与 `Qwen3-ASR` 绑 `Vulkan1` 满速走副卡。
- **`16g` 模式**（单卡 7.5–19 GiB，如 **Colab T4** / RTX 4060 Ti 16 GB）：`Drama-3` 绑 `Vulkan0` + RAM 混合卸载，`Irodori v5` 与 `Qwen3-ASR` 走 CPU/RAM。
- **`cpu` 模式**（无 GPU）：启动 WebUI + 可选 `irodori-cpu` + ElevenLabs 云端模式。

## 快速开始

### 方式一：云端显卡一键部署（推荐）

- **Kaggle T4 × 2 / Google Colab（A100 / L4 / T4）**：直接导入 [`deploy/notebooks/zh-asmr-studio-cloud.ipynb`](deploy/notebooks/zh-asmr-studio-cloud.ipynb) 按序运行即可（详见 [`docs/CLOUD_DEPLOY.md`](docs/CLOUD_DEPLOY.md)）。
- **Ubuntu 云主机（RunPod / AutoDL / Vast.ai 等）**：

```bash
git clone https://github.com/deepdarkssj/zh-asmr-studio.git
cd zh-asmr-studio

# 安装系统依赖、speech.cpp、irodori-cpu，校验/修复 Vulkan 并拉取模型（可加 --ensure-node）
bash deploy/cloud-gpu/setup-cloud-gpu.sh
pnpm install

# 可选：配置 ElevenLabs API Key（留空不影响本地显卡推理）
cp deploy/cloud-gpu/.env.example .env

# 启动全套后端与 WebUI（auto 自动匹配 32g / 24g / t4x2 / 16g / cpu 模式）
bash deploy/cloud-gpu/start-cloud.sh --vram-mode auto
```

在**本地电脑终端**通过 SSH 端口转发访问 WebUI：

```bash
ssh -N -L 3000:127.0.0.1:3000 <user>@<cloud-host>
```

然后在本地浏览器打开 `http://127.0.0.1:3000`。详细说明（含 Docker Compose 与 Vulkan 环境检查）见 [`docs/CLOUD_DEPLOY.md`](docs/CLOUD_DEPLOY.md)。

### 方式二：无显卡本地启动 WebUI（搭配 ElevenLabs / 远程 GPU）

要求 **Node.js ≥ 22** 与 **pnpm ≥ 12.14.0**：

```bash
pnpm install
pnpm webui --port 3000
```

在网页右上角「设置」中填入远程 GPU 的 `Drama-3` / `Irodori` 地址，或直接填入 ElevenLabs API Key 即可使用。

### 方式三：CLI 混合流水线

```bash
# 1. 构建中文参考音色（留空文本自动调用 qwen3-asr-0.6b 转写）
node scripts/make-voice.mjs --model drama-3 --lang zh --auto-transcript --out voices/drama3/gentle.voice.gguf ref.wav

# 2. 运行中文 + Irodori 舔耳 + ElevenLabs 混合脚本批量合成与质检
node scripts/batch-tts.mjs examples/zh-hybrid-asmr.json --out-dir work/takes \
  --drama-server http://127.0.0.1:8201 \
  --irodori-server http://127.0.0.1:8202 \
  --asr-server http://127.0.0.1:8203

# 3. 单独质检音频（中文台词 / 非人声舔耳）
node scripts/audit-take.mjs work/takes/01_welcome.wav --lang zh --asr qwen3-asr-0.6b
node scripts/audit-take.mjs work/takes/02_ear_lick.wav --asr haas-ja-v1.5 --nonverbal --no-tail-check

# 4. 双耳立体声母带混音（支持 pan / pan_end 跨耳移动与循环环境底噪）
node scripts/assemble-asmr.mjs examples/zh-timeline-binaural.json --channels 2 \
  --out work/master.wav --timeline work/timeline.json
```

> **提示（`speech.cpp 0.20.0`）：** 不要在同一个 `speech serve` 进程中混载 TTS 模型、`haas-ja-v1.5` 与 `--add-voice`（参考 [nyosegawa/speech.cpp#307](https://github.com/nyosegawa/speech.cpp/issues/307)）。`audit-take.mjs` 与 `batch-tts.mjs` 默认以独立命令调用 `haas-ja-v1.5`。

## 开发与质量门禁

```bash
pnpm install
pnpm format   # Prettier 格式化
pnpm check    # prettier --check + vitest run --coverage（语句/分支/函数/行均 >= 95%）
```

## 上游致谢与许可

- 本项目基于 [`shino369/japanese-tts-asmr`](https://github.com/shino369/japanese-tts-asmr)（MIT License）扩展改造，完整保留其原有日语 CLI 能力、参考文档与 [`LICENSE`](LICENSE)。
- 模型权重遵循各自上游协议（Irodori-TTS v5 / Drama-3 / Qwen3-ASR 等详见 [`SKILL.md`](SKILL.md)）。
- 原仓库中的 [E-chan](https://github.com/shino369/echan#license) 插画、横幅、动画与演示视频不适用 MIT 协议，版权归 `shino369` 所有。
