import { describe, expect, test } from 'vitest';
import {
  detectLanguage,
  foldChineseTradToSimp,
  normalizeJa,
  normalizeText,
  normalizeZh,
  normalizeZhDigits,
  stripTtsTags,
} from '../lib/text-norm.mjs';

describe('text-norm', () => {
  test('stripTtsTags strips speaker tags, scoped tags, square and Chinese full-width brackets', () => {
    expect(stripTtsTags('<|speaker:0|><whisper>[轻声]【备注】你好</whisper>')).toBe('你好');
    expect(stripTtsTags('')).toBe('');
  });

  test('foldChineseTradToSimp and normalizeZhDigits convert common chars and digits', () => {
    expect(foldChineseTradToSimp('歡迎回來，這裡好安靜')).toBe('欢迎回来，这里好安静');
    expect(foldChineseTradToSimp('')).toBe('');
    expect(normalizeZhDigits('3, 2, 1, 0')).toBe('三, 二, 一, 零');
    expect(normalizeZhDigits('')).toBe('');
  });

  test('normalizeJa and normalizeZh handle punctuation and folding', () => {
    expect(normalizeJa('<whisper>[soft] テスト、おはよう〜！</whisper>')).toBe('てすとおはよう');
    expect(normalizeJa('')).toBe('');
    expect(normalizeZh('[轻声贴耳]<whisper>3、2、1……覺得好睏嗎？</whisper>')).toBe(
      '三二一觉得好困吗'
    );
    expect(normalizeZh('')).toBe('');
  });

  test('detectLanguage and normalizeText route ja/zh/auto accurately', () => {
    expect(detectLanguage('[whisper] おかえり')).toBe('ja');
    expect(detectLanguage('[whisper] 欢迎回来')).toBe('zh');
    expect(detectLanguage('hello world')).toBe('auto');
    expect(normalizeText('歡迎回來！', 'zh')).toBe('欢迎回来');
    expect(normalizeText('テスト', 'ja')).toBe('てすと');
    expect(normalizeText('歡迎回來！')).toBe('欢迎回来');
    expect(normalizeText('テスト')).toBe('てすと');
  });
});
