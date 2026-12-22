# 耳畔工坊（Chinese & Hybrid ASMR Studio）

基于 [`shino369/japanese-tts-asmr`](https://github.com/shino369/japanese-tts-asmr) 扩展改造，完整保留原有日语 CLI 工作流兼容性，新增：

- **云端显卡 `drama-3` 中文贴耳低语**（44.1 kHz，支持中/英文导演标签、`<whisper>`/`<soft>`/`<slow>` 与参考音色克隆）
- **`irodori-tts-v5` 纯非人声舔耳/湿音 SFX**（48 kHz，搭配 `haas-ja-v1.5 --nonverbal` 防日语词汇泄露质检）
- **ElevenLabs 云端 TTS 全兼容**（`eleven_v4` / `eleven_v4_turbo` / `eleven_v3` / `eleven_multilingual_v2` / `eleven_flash_v2_5`，支持 `auto` 订阅等级自动降级）
- **双耳立体声母带混音台**（可选 2ch 等功率 `pan` / `pan_end` 跨耳移动 + 可选循环环境底噪 `bed`）
- **零依赖 WebUI 制作台 + 一键云端 GPU 部署脚本 + 中文操作指引**

## 快速启动 WebUI

```bash
pnpm install
pnpm webui --port 3000
```

打开浏览器访问 `http://127.0.0.1:3000`。

## 文档入口

- [中文操作与提示词指引（docs/GUIDE.md）](docs/GUIDE.md)
- [云端显卡部署指南（docs/CLOUD_DEPLOY.md）](docs/CLOUD_DEPLOY.md)
- 混合示例脚本：[`examples/zh-hybrid-asmr.json`](examples/zh-hybrid-asmr.json)、[`examples/zh-drama3-asmr.json`](examples/zh-drama3-asmr.json)、[`examples/zh-elevenlabs-asmr.json`](examples/zh-elevenlabs-asmr.json)、[`examples/zh-timeline-binaural.json`](examples/zh-timeline-binaural.json)

## 开发与校验

```bash
pnpm check   # prettier --check + vitest run --coverage（要求四项覆盖率 >= 95%）
```
