/**
 * Text normalization and lightweight language detection for Japanese and Chinese TTS/ASR QA.
 * Zero runtime dependencies.
 */

const TRAD_TO_SIMP_PAIRS = [
  ['這', '这'],
  ['麼', '么'],
  ['覺', '觉'],
  ['點', '点'],
  ['聽', '听'],
  ['說', '说'],
  ['話', '话'],
  ['閉', '闭'],
  ['輕', '轻'],
  ['聲', '声'],
  ['邊', '边'],
  ['裡', '里'],
  ['裏', '里'],
  ['後', '后'],
  ['氣', '气'],
  ['夢', '梦'],
  ['頭', '头'],
  ['臉', '脸'],
  ['懷', '怀'],
  ['讓', '让'],
  ['來', '来'],
  ['別', '别'],
  ['嗎', '吗'],
  ['會', '会'],
  ['時', '时'],
  ['間', '间'],
  ['對', '对'],
  ['歡', '欢'],
  ['愛', '爱'],
  ['給', '给'],
  ['關', '关'],
  ['開', '开'],
  ['響', '响'],
  ['動', '动'],
  ['靜', '静'],
  ['體', '体'],
  ['緩', '缓'],
  ['鬆', '松'],
  ['進', '进'],
  ['過', '过'],
  ['還', '还'],
  ['沒', '没'],
  ['樣', '样'],
  ['個', '个'],
  ['們', '们'],
  ['為', '为'],
  ['從', '从'],
  ['當', '当'],
  ['經', '经'],
  ['發', '发'],
  ['現', '现'],
  ['無', '无'],
  ['與', '与'],
  ['長', '长'],
  ['門', '门'],
  ['問', '问'],
  ['見', '见'],
  ['親', '亲'],
  ['觸', '触'],
  ['溫', '温'],
  ['軟', '软'],
  ['緊', '紧'],
  ['張', '张'],
  ['睏', '困'],
  ['風', '风'],
  ['寶', '宝'],
  ['貝', '贝'],
  ['濕', '湿'],
  ['潤', '润'],
  ['撫', '抚'],
  ['擁', '拥'],
  ['貼', '贴'],
  ['嘆', '叹'],
  ['淚', '泪'],
  ['願', '愿'],
  ['記', '记'],
  ['數', '数'],
  ['兩', '两'],
  ['萬', '万'],
  ['億', '亿'],
  ['幾', '几'],
  ['誰', '谁'],
  ['幹', '干'],
  ['總', '总'],
  ['實', '实'],
  ['際', '际'],
  ['誠', '诚'],
  ['確', '确'],
  ['認', '认'],
  ['識', '识'],
  ['許', '许'],
  ['離', '离'],
  ['飛', '飞'],
  ['雲', '云'],
  ['電', '电'],
  ['腦', '脑'],
  ['機', '机'],
  ['號', '号'],
  ['碼', '码'],
  ['錯', '错'],
  ['難', '难'],
  ['題', '题'],
  ['專', '专'],
  ['業', '业'],
  ['練', '练'],
  ['習', '习'],
  ['學', '学'],
  ['書', '书'],
  ['畫', '画'],
  ['樂', '乐'],
  ['詞', '词'],
  ['語', '语'],
  ['頻', '频'],
  ['錄', '录'],
  ['製', '制'],
  ['導', '导'],
  ['師', '师'],
  ['劇', '剧'],
  ['場', '场'],
  ['節', '节'],
  ['鐘', '钟'],
  ['壓', '压'],
  ['釋', '释'],
  ['緒', '绪'],
  ['飄', '飘'],
  ['蕩', '荡'],
  ['療', '疗'],
  ['癒', '愈'],
  ['護', '护'],
  ['獨', '独'],
  ['處', '处'],
  ['單', '单'],
  ['純', '纯'],
  ['淨', '净'],
  ['寧', '宁'],
  ['謐', '谧'],
  ['涼', '凉'],
  ['熱', '热'],
  ['燙', '烫'],
  ['癢', '痒'],
  ['顫', '颤'],
  ['縮', '缩'],
  ['窩', '窝'],
  ['燈', '灯'],
  ['滅', '灭'],
  ['鄉', '乡'],
  ['額', '额'],
  ['頰', '颊'],
  ['頸', '颈'],
  ['脈', '脉'],
  ['夠', '够'],
  ['隻', '只'],
  ['雙', '双'],
  ['側', '侧'],
  ['轉', '转'],
  ['睜', '睁'],
  ['聞', '闻'],
  ['嚐', '尝'],
  ['變', '变'],
  ['漸', '渐'],
  ['曖', '暧'],
  ['嬌', '娇'],
  ['調', '调'],
  ['誇', '夸'],
  ['獎', '奖'],
  ['勵', '励'],
  ['傷', '伤'],
  ['擔', '担'],
  ['慮', '虑'],
  ['憊', '惫'],
  ['煩', '烦'],
  ['惱', '恼'],
  ['拋', '抛'],
  ['係', '系'],
  ['唄', '呗'],
  ['喲', '哟'],
];

const TRAD_TO_SIMP_MAP = new Map(TRAD_TO_SIMP_PAIRS);
const ZH_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** Strip speaker tags, scoped XML-like tags, square-bracket cues, and full-width Chinese brackets. */
export function stripTtsTags(text) {
  if (!text) return '';
  return String(text)
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/【[^】]*】/g, '');
}

/** Fold common Traditional Chinese characters to Simplified Chinese equivalents. */
export function foldChineseTradToSimp(text) {
  if (!text) return '';
  let out = '';
  for (const ch of String(text)) {
    out += TRAD_TO_SIMP_MAP.get(ch) ?? ch;
  }
  return out;
}

/** Map ASCII digits 0-9 to Chinese numerals for countdown and number comparison. */
export function normalizeZhDigits(text) {
  if (!text) return '';
  return String(text).replace(/[0-9]/g, (d) => ZH_DIGITS[Number(d)]);
}

/** Strip TTS tags, punctuation, and whitespace; fold katakana to hiragana for Japanese QA. */
export function normalizeJa(text) {
  if (!text) return '';
  const stripped = stripTtsTags(text)
    .replace(/[\s\p{P}\p{S}ー〜～…・]/gu, '')
    .toLowerCase();
  let out = '';
  for (const ch of stripped) {
    const code = ch.codePointAt(0);
    // Katakana U+30A1..U+30F6 -> Hiragana U+3041..U+3096
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCodePoint(code - 0x60);
    } else {
      out += ch;
    }
  }
  return out;
}

/** Strip TTS tags, normalize NFKC, fold Trad->Simp, normalize digits, and strip punctuation for Chinese QA. */
export function normalizeZh(text) {
  if (!text) return '';
  return normalizeZhDigits(foldChineseTradToSimp(stripTtsTags(text).normalize('NFKC')))
    .replace(/[\s\p{P}\p{S}ー〜～…・]/gu, '')
    .toLowerCase();
}

/** Detect whether text is primarily Japanese, Chinese, or unspecified ('auto'). */
export function detectLanguage(text) {
  const cleaned = stripTtsTags(text);
  if (/[\u3040-\u30ff]/.test(cleaned)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(cleaned)) return 'zh';
  return 'auto';
}

/** Normalize text according to language ('ja', 'zh', or 'auto'). */
export function normalizeText(text, lang = 'auto') {
  if (lang === 'ja') return normalizeJa(text);
  if (lang === 'zh') return normalizeZh(text);
  return detectLanguage(text) === 'zh' ? normalizeZh(text) : normalizeJa(text);
}
