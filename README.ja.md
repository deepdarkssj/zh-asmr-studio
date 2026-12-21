<p align="center">
  <img src="assets/banner.png" alt="japanese-tts-asmr — Local Japanese TTS & Whispered ASMR Toolkit" width="100%" />
</p>

# japanese-tts-asmr

[English](README.md) · [「甘々添い寝ASMR」を聴く（2分16秒）](https://shino369.github.io/japanese-tts-asmr/)

[speech.cpp](https://github.com/nyosegawa/speech.cpp) および [irodori-cpu](https://github.com/nyosegawa/irodori-cpu) を使って、**ローカル環境で日本語音声合成・キャラクターセリフ・朗読・囁き ASMR を高品質に制作するための Agent Skill ＆ 依存ゼロ Node.js CLI ツールキット**です。

## Agent Skill としてインストール

```bash
npx skills add shino369/japanese-tts-asmr
```

Claude Code、OpenAI Codex CLI、Antigravity (`agy`)、DeepSeek Harness (`dsh`) など Agent Skills 対応ハーネスで利用できます。スキルの入口は [`SKILL.md`](SKILL.md) です。

## 収録内容

- **制作スキル・実践リファレンス**
  - [`SKILL.md`](SKILL.md) — ランタイム・モデル選定、ボイス設計、ネイティブタグ、ストリーミング、長文朗読、品質チェック、落とし穴まとめ
  - [`references/asmr.md`](references/asmr.md) — 囁き ASMR 演出、`<soft>` と `<whisper>` の分離、リップ音／耳舐めのアンカー記述と `cfg_scale_tag` / `cfg_scale_speaker` 調整、催眠ボイスの間合い設計、Haas-ja-v1.5 による音漏れ自動スクリーニング
  - [`references/irodori.md`](references/irodori.md) — Irodori-TTS v5（RF / MF / PDD4 / PDD2）・v4.1 のタグ、ボイスキャプション、v5 継続生成（continuation）
  - [`references/drama3ja.md`](references/drama3ja.md) / [`references/drama3ja-tags.md`](references/drama3ja-tags.md) — Drama-3-Japanese のセットアップ、リファレンス準備、タグ集
  - [`references/irodori-cpu.md`](references/irodori-cpu.md) — CPU 専用 v5 ランタイム（`irodori-cpu`）
  - [`references/benchmark.md`](references/benchmark.md) — VRAM / 初音レイテンシ / CER / RTFx 実測ベンチマーク
- **同梱 CLI スクリプト**（Node.js ≥ 24、純 ESM、ランタイム依存ゼロ）
  - [`scripts/audit-take.mjs`](scripts/audit-take.mjs) — クリップ・無音チェック、Irodori 向けの末尾 50 ms `-35 dB` 切り終わり検出、`speech asr haas-ja-v1.5` による欠落語チェックおよび `--nonverbal` 非言語 ASMR 音漏れ検出
  - [`scripts/batch-tts.mjs`](scripts/batch-tts.mjs) — JSON 台本マニフェストからの UTF-8 安全なバッチ生成（`speech serve` HTTP / `speech tts` CLI 両対応）、QA 失敗時のシード自動リトライ、Irodori v5 継続生成の直前クリップ自動トリム
  - [`scripts/assemble-asmr.mjs`](scripts/assemble-asmr.mjs) — コサインフェード・クロスフェード・C¹ ソフトニーリミッタによる 48 kHz シームレス結合とタイムスタンプ JSON 出力
  - [`scripts/make-voice.mjs`](scripts/make-voice.mjs) — UTF-8 安全な `speech voice` ラッパー（Windows PowerShell 5.1 の日本語文字化け回避）、リファレンス長チェック、Drama 3 向け `--auto-transcript`（Haas-ja-v1.5）、`ffmpeg` 無音区間からの 10〜15 秒スパン提案

## クイックスタート（CLI スクリプト）

**Node.js ≥ 24** と [`speech.cpp`](https://github.com/nyosegawa/speech.cpp)（`haas-ja-v1.5` を使う場合は `0.20.0+` 推奨）が必要です。

```bash
# 1. OS を問わず UTF-8 安全にボイスファイルを作成
node scripts/make-voice.mjs --model irodori-tts-v5 --out voices/echan-irodori.voice.gguf ref.wav

# Drama-3-Japanese 向け（ローカル GGUF パスを指定）: Haas-ja-v1.5 で自動文字起こししてボイス作成
node scripts/make-voice.mjs --model "./models/Drama-3-Japanese-Q4_K.gguf" --out voices/echan.voice.gguf --auto-transcript ref.wav

# 2. ボイスを登録してローカル speech.cpp サーバーを起動（--server 省略時はマニフェストの voice_file を使って speech tts CLI で実行）
speech serve irodori-tts-v5 --port 8199 --add-voice echan=voices/echan-irodori.voice.gguf

# 3. JSON 台本からバッチ生成（マニフェスト内の相対パスはマニフェスト配置フォルダ基準）
node scripts/batch-tts.mjs examples/whisper-asmr.json --out-dir work/takes --server http://127.0.0.1:8199

# 4. 単体ファイルまたはフォルダ内のテイクを一括監査（耳舐め・ちゅぱ音は --nonverbal）
node scripts/audit-take.mjs work/takes --asr haas-ja-v1.5
node scripts/audit-take.mjs work/takes/03_ear_lick_sfx.wav --asr haas-ja-v1.5 --nonverbal --no-tail-check

# 5. 複数テイクを 48 kHz マスター WAV にシームレス結合＋タイムスタンプ出力
node scripts/assemble-asmr.mjs examples/timeline.json --out work/master.wav --timeline work/timeline.json
```

> **注意（`speech.cpp 0.20.0`）：** 1つの `speech serve` プロセスで TTS モデルと `haas-ja-v1.5` を `--add-voice` 付きで同居起動すると失敗します（[nyosegawa/speech.cpp#307](https://github.com/nyosegawa/speech.cpp/issues/307)）。`audit-take.mjs` / `batch-tts.mjs` のように `speech asr haas-ja-v1.5` を単体呼び出ししてください。

## 開発・テスト

```bash
pnpm install
pnpm check   # prettier --check + vitest run --coverage（95% しきい値）
```

## ライセンス

MIT（[`LICENSE`](LICENSE)）。各モデルウェイトのライセンスは配布元に従います（[`SKILL.md`](SKILL.md) を参照）。

[エーちゃん](https://github.com/shino369/echan#license)のイラスト、バナー、アニメーション、デモ動画は MIT ライセンスの対象外です。© shino369. All rights reserved.
