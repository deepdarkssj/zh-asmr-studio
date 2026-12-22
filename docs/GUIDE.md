# 耳畔工坊 — 中文与混合 ASMR 操作与提示词指引

本工作台融合了三种互补能力，在同一个 WebUI / 同一套 JSON 脚本中完成创作、质检与双耳母带输出：

1. **Drama-3（`drama-3`，44.1 kHz）**：负责高质量中文贴耳低语、哄睡倒计时、剧情对话与 10–15 s 参考音色克隆。
2. **Irodori-TTS v5（`irodori-tts-v5`，48 kHz）**：专责逼真非人声**舔耳、湿吻、啾啪、轻吞咽与口腔湿音 SFX**，并用 `haas-ja-v1.5 --nonverbal` 自动过滤日语人声泄露。
3. **ElevenLabs（云端 API）**：零本地显卡依赖，兼容 `eleven_v4`、`eleven_v4_turbo`、`eleven_v3`、`eleven_multilingual_v2`、`eleven_flash_v2_5`。

## 1. WebUI 四大工作区速览

| 标签页         | 主要用途                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **脚本创作室** | 加载混合/纯 Drama-3/ElevenLabs 模板，增删排序台词，一键插入实测标签与舔耳配方，调节双耳声像 `Pan`，单句生成 / 换 Seed 重抽 / 批量生成全部并查看波形与 QA            |
| **音色工坊**   | 上传 6–15 s 干净干声 WAV，自动检测最佳片段，构建 `.voice.gguf` 并浏览本地/ElevenLabs 音色库                                                                         |
| **母带混音台** | 预览各段 L/C/R 声像定位，设置输出采样率（推荐 48 kHz）、双耳立体声 2ch、软拐点限幅阈值、挂载并循环环境底噪（雨声/白噪音），一键导出 `master.wav` 与 `timeline.json` |
| **操作指引**   | 内置阅读本手册与云端部署文档，代码块支持一键复制                                                                                                                    |

首次使用请先点击右上角 **「设置」**，确认 Drama-3 / Irodori / ASR 地址，或填入 **ElevenLabs API Key**，再点击「保存并检测连接」。

## 2. Drama-3 中文 ASMR 写法与技巧

### 常用控制标签

| 效果        | 推荐写法                                                   | 说明                                             |
| ----------- | ---------------------------------------------------------- | ------------------------------------------------ |
| 近麦贴耳    | `[轻声贴耳]` / `[whispering]`                              | 放在句首即可引导近讲效应                         |
| 气声低语    | `[气声低语]`                                               | 降低声带振动，突出气息                           |
| 轻叹 / 呼气 | `[轻叹]` / `[breathy sigh]`                                | 放句首或分句间制造呼吸感                         |
| 吸气 / 轻笑 | `[soft inhale]` / `[soft chuckle]`                         | 英文事件标签识别稳定                             |
| 长停顿      | `[long pause]`                                             | 近似停顿；如需精确秒数请拆成两行用 `gap_ms` 控制 |
| 词级包裹    | `<whisper>…</whisper>`、`<soft>…</soft>`、`<slow>…</slow>` | 仅作用于标签内的文字，建议按句闭合               |

### 实用原则

- **短句优先**：每行 1–2 句、不超过 40–60 字，便于单句重抽与控制停顿节奏。
- **固定声线**：不要长期用 `voice: "none"` 拼接长脚本，请在「音色工坊」上传一段 10–15 s 的真实中文耳语干声并生成 `.voice.gguf`。
- **防参数冲突**：不要把 `instructions`、`cfg_scale_tag`、`original_audio` 等 Irodori 参数传给 Drama-3（本工具的引擎路由会自动过滤）。

## 3. Irodori-TTS v5 舔耳与口腔湿音防翻车规则

通用中文大模型很难靠文本稳定合成逼真舔耳水音，因此本工作台用 **Irodori-TTS v5** 专门生成纯非人声音效：

- **必须使用 `<soft>[intimate, breathy]`，不要用 `<whisper>`**：纯 `<whisper>` 会抽掉口腔共鸣，让舔耳变成干摩擦或风声。
- **一定要带锚点词和复数湿音标签**：例如 `[wet mouth and tongue sounds]んっ……[wet licking and sucking sounds]れろっ……ちゅるっ……ぺろっ……`。
- **绝不要以裸标签结尾**：句尾必须落在一个轻呼气（如 `はぁ……`）上，避免爆音或 `-0.6 dB` 截断尖峰。
- **推荐参数**：`cfg_scale_tag: 8.0–8.2`、`cfg_scale_speaker: 3.0–3.1`、`nonverbal: true`、`tail_check: false`。
- **防日语字词泄露**：质检时自动调用 `haas-ja-v1.5 --nonverbal`；只要识别出任何日语假名（如误念出「ぺろぺろ」「れろ」），会自动判为未通过并换 Seed 重试。

## 4. ElevenLabs 兼容与订阅等级说明

在「设置」中填入 ElevenLabs API Key 后（仅保存在后端内存/环境变量，接口不会回传明文 Key），即可在脚本中混用 ElevenLabs 行。

### `output_format` 自动降级策略（推荐 `auto`）

| 格式            | 采样率        | 最低订阅等级    | 说明                                                     |
| --------------- | ------------- | --------------- | -------------------------------------------------------- |
| `pcm_44100`     | 44.1 kHz 无损 | **Pro 及以上**  | 最佳，工具自动封装 44 字节 WAV 头，零 `ffmpeg` 依赖      |
| `pcm_24000`     | 24 kHz 无损   | 视账户权限      | 无损 PCM，自动封装 WAV                                   |
| `mp3_44100_128` | 44.1 kHz 有损 | **Free 及以上** | 免费版可用，自动调用 `ffmpeg` 解码为 44.1 kHz 16-bit WAV |

### 模型选择建议

- **`eleven_v4` / `eleven_v4_turbo`**：最新高表现力模型，支持 `[whispering]`、`[chuckles]` 等行内音频标签（v4 仅生效 `stability` 与 `similarity_boost`）。
- **`eleven_v3`**：音频标签（`[whispers]`、`[sighs]`、`[long pause]`）成熟稳定，单次上限 5,000 字符。
- **`eleven_flash_v2_5`**：约半价且速度最快，适合草稿试听。

## 5. 双耳立体声母带与环境底噪

- **Pan 声像范围**：`-1.0`（纯左耳）→ `0`（正中）→ `+1.0`（纯右耳），采用等功率声像曲线避免中间响度突变。
- **跨耳移动（`pan_end`）**：在 JSON 或混合模板中为舔耳片段同时设置 `pan: -0.85`、`pan_end: 0.75`，可实现从左耳滑到右耳的环绕听感。
- **软拐点限幅（`soft_knee: 0.78`）**：湿音峰值容易逼近 `0 dB`，使用软限幅而不是硬削波可以避免刺耳爆裂声。
- **环境底噪（`bed`）**：推荐设为 `-20 dB` 到 `-26 dB` 并开启循环铺底，让各句静音间隔更自然连贯。

## 6. CLI 常用命令速查

```bash
# 1. 启动 WebUI
pnpm webui --port 3000

# 2. 构建中文 Drama-3 参考音色（自动调用 qwen3-asr-0.6b 转写中文文本）
node scripts/make-voice.mjs --model drama-3 --lang zh --auto-transcript \
  --out voices/drama3/gentle.voice.gguf ref.wav

# 3. 批量生成中文 + Irodori 舔耳混合脚本
node scripts/batch-tts.mjs examples/zh-hybrid-asmr.json --out-dir work/takes \
  --drama-server http://127.0.0.1:8201 \
  --irodori-server http://127.0.0.1:8202

# 4. 单独审计中文台词 / 纯非人声舔耳 SFX
node scripts/audit-take.mjs work/takes/01_zh_welcome.wav --lang zh --asr qwen3-asr-0.6b --expected "欢迎回来"
node scripts/audit-take.mjs work/takes/02_ear_lick_sfx.wav --asr haas-ja-v1.5 --nonverbal --no-tail-check

# 5. 双耳立体声母带拼接
node scripts/assemble-asmr.mjs examples/zh-timeline-binaural.json \
  --out work/master.wav --timeline work/timeline.json
```

## 7. 常见问题排错

- **Drama-3 报 HTTP 400**：检查是否混传了 `instructions` 或 `cfg_scale_tag`；如使用 CLI，请确保 `speech.cpp >= 0.20.0`。
- **Irodori 舔耳听起来像在说话**：确认使用了 `<soft>[intimate, breathy]`（非 `<whisper>`），`cfg_scale_tag` 提高到 `8.0–8.2`，并开启 `haas-ja-v1.5 --nonverbal` 自动重试。
- **ElevenLabs 免费 Key 报 403**：保持输出格式为 `auto` 或 `mp3_44100_128`，并确保机器已安装 `ffmpeg`。
- **中文气声 ASR 覆盖率偏低**：极轻耳语失声带基频后容易同音误识别，可适当放宽 `min_coverage`（如 `0.55`）并始终以**人工戴耳机试听**为最终标准。
