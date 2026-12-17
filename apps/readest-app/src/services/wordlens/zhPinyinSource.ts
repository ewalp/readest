import { pinyin } from 'pinyin-pro';
import { isDifficult } from './difficulty';
import type { GlossEntry, GlossOccurrence, GlossSource } from './types';

export interface ZhOverrideEntry {
  pinyin?: string;
  gloss?: string;
  /** Optional 3-10 char surrounding snippet from the text to disambiguate polyphones (e.g. "人见其少时"). */
  context?: string;
}

/**
 * Common / Rare Han character difficulty metrics based on character stroke/frequency heuristic.
 * Rare/difficult characters or words return rank > cutoff (e.g. 15000); common words return rank 1000.
 */
function getZhRank(word: string): number {
  if (!word) return 0;
  let maxCodePoint = 0;
  for (const char of word) {
    const code = char.codePointAt(0) ?? 0;
    if (code > maxCodePoint) maxCodePoint = code;
  }
  // 生僻字/拓展区字 (C2 级别: >= 24000)
  if (maxCodePoint > 0x9fff || maxCodePoint < 0x4e00) {
    return 30000;
  }

  // 四字成语/长词 (C1 级别: >= 18000)
  if (word.length >= 4) {
    return 20000;
  }

  // 三字词 (B2 级别: >= 15000)
  if (word.length === 3) {
    return 16000;
  }

  // 双字词汇 (B1 级别: >= 12000)
  if (word.length === 2) {
    return 13000;
  }

  // 基础双字/单字 (A1/A2 级别: 9000 >= A2 cutoff 9000)
  return 9000;
}

// Built-in standard dictionary for high-frequency Modern + Classical Chinese (文言文) polyphones & proper nouns
const BUILTIN_POLYPHONE_DICT: Record<string, string> = {
  // 文言文高频破读与多音词
  少时: 'shào shí',
  少年: 'shào nián',
  少壮: 'shào zhuàng',
  少小: 'shào xiǎo',
  少长: 'shào zhǎng',
  老少: 'lǎo shào',
  男女老少: 'nán nǚ lǎo shào',
  好学: 'hào xué',
  好古: 'hào gǔ',
  好德: 'hào dé',
  好色: 'hào sè',
  好名: 'hào míng',
  好胜: 'hào shèng',
  好恶: 'hào wù',
  恶之: 'wù zhī',
  厌恶: 'yàn wù',
  羞恶: 'xiū wù',
  语之: 'yù zhī',
  自省: 'zì xǐng',
  反省: 'fǎn xǐng',
  省察: 'xǐng chá',
  省身: 'xǐng shēn',
  省亲: 'xǐng qīn',
  日三省: 'rì sān xǐng',
  长者: 'zhǎng zhě',
  长幼: 'zhǎng yòu',
  年长: 'nián zhǎng',
  师长: 'shī zhǎng',
  尊长: 'zūn zhǎng',
  夫子: 'fū zǐ',
  大夫: 'dài fu',
  士大夫: 'shì dài fu',
  千乘: 'qiān shèng',
  万乘: 'wàn shèng',
  弱冠: 'ruò guàn',
  冠礼: 'guàn lǐ',
  加冠: 'jiā guàn',
  经传: 'jīng zhuàn',
  传记: 'zhuàn jì',
  列传: 'liè zhuàn',
  自传: 'zì zhuàn',
  中庸: 'zhōng yōng',
  中节: 'zhòng jié',
  正中: 'zhèng zhòng',
  乐山: 'yào shān',
  乐水: 'yào shuǐ',
  礼乐: 'lǐ yuè',
  雅乐: 'yǎ yuè',
  道观: 'dào guàn',
  遗之: 'wèi zhī',
  馈遗: 'kuì wèi',
  数见: 'shuò jiàn',
  频数: 'pín shuò',
  臧否: 'zāng pǐ',
  否泰: 'pǐ tài',
  否极泰来: 'pǐ jí tài lái',
  阿谀: 'ē yú',
  从容: 'cóng róng',
  侍从: 'shì cóng',
  勉强: 'miǎn qiǎng',
  强迫: 'qiǎng pò',
  相称: 'xiāng chèn',
  称职: 'chèn zhí',
  押解: 'yā jiè',
  解元: 'jiè yuán',
  解送: 'jiè sòng',
  退避三舍: 'tuì bì sān shè',
  王天下: 'wàng tiān xià',
  可汗: 'kè hán',
  单于: 'chán yú',
  会稽: 'kuài jī',
  稽山: 'jī shān',
  勾践: 'gōu jiàn',
  揣度: 'chuǎi duó',
  忖度: 'cǔn duó',
  审度: 'shěn duó',
  度之: 'duó zhī',
  处之: 'chǔ zhī',
  相处: 'xiāng chǔ',
  出处: 'chū chù',
  朝廷: 'cháo tíng',
  朝代: 'cháo dài',
  朝见: 'cháo jiàn',
  上朝: 'shàng cháo',
  早朝: 'zǎo cháo',
  朝夕: 'zhāo xī',
  一朝: 'yī zhāo',
  间或: 'jiàn huò',
  反间: 'fǎn jiàn',
  离间: 'lí jiàn',
  舍弃: 'shě qì',
  取舍: 'qǔ shě',
  施舍: 'shī shě',
  行伍: 'háng wǔ',
  德行: 'dé xíng',
  品行: 'pǐn xíng',
  言行: 'yán xíng',
  修行: 'xiū xíng',
  躬行: 'gōng xíng',
  知行: 'zhī xíng',
  知行合一: 'zhī xíng hé yī',
  力行: 'lì xíng',
  笃行: 'dǔ xíng',
  不亦说乎: 'bù yì yuè hū',
  浩浩汤汤: 'hào hào shāng shāng',
  委蛇: 'wēi yí',
  // 现代汉语高频多音词
  会计: 'kuài jì',
  会计师: 'kuài jì shī',
  财会: 'cái kuài',
  做会计: 'zuò kuài jì',
  高科技行业: 'gāo kē jì háng yè',
  行业: 'háng yè',
  这个行业: 'zhè ge háng yè',
  本行业: 'běn háng yè',
  同行: 'tóng háng',
  银行: 'yín háng',
  行长: 'háng zhǎng',
  行规: 'háng guī',
  行话: 'háng huà',
  行走: 'xíng zǒu',
  行动: 'xíng dòng',
  行为: 'xíng wéi',
  重阳: 'chóng yáng',
  重复: 'chóng fù',
  重新: 'chóng xīn',
  重申: 'chóng shēn',
  重要: 'zhòng yào',
  重心: 'zhòng xīn',
  重量: 'zhòng liàng',
  音乐: 'yīn yuè',
  乐曲: 'yuè qǔ',
  乐队: 'yuè duì',
  乐意: 'lè yì',
  快乐: 'kuài lè',
  便宜: 'pián yi',
  便当: 'biàn dang',
  便利: 'biàn lì',
  方便: 'fāng biàn',
  感觉: 'gǎn jué',
  觉得: 'jué de',
  睡觉: 'shuì jiào',
  差别: 'chā bié',
  出差: 'chū chāi',
  参差: 'cēn cī',
};

const BUILTIN_PHRASES_SORTED = Object.entries(BUILTIN_POLYPHONE_DICT).sort(
  (a, b) => b[0].length - a[0].length,
);

const formatZhGloss = (py?: string, gloss?: string): string => {
  const cleanP = py?.trim() ?? '';
  const cleanG = gloss?.trim() ?? '';
  if (cleanP && cleanG) return `${cleanP} · ${cleanG}`;
  return cleanP || cleanG;
};

/** Cache for global AI-verified word-level overrides. */
const aiCorrectionCache = new Map<string, ZhOverrideEntry>();

/** Cache for context-anchored AI-verified overrides (e.g. "少" inside "人见其少时" -> "shào"). */
const aiContextualCache: Array<{ word: string; context: string; pinyin: string; gloss?: string }> =
  [];

/**
 * In-memory Chinese GlossSource powered by `pinyin-pro` with context-aware polyphone support
 * (Classical + Modern Chinese) and dynamic AI override correction cache.
 */
export class DynamicZhPinyinSource implements GlossSource {
  #overrides: Map<string, ZhOverrideEntry>;
  #contextualOverrides: Array<{ word: string; context: string; pinyin: string; gloss?: string }>;

  constructor(overrides?: Map<string, ZhOverrideEntry>) {
    this.#overrides = overrides ?? new Map();
    this.#contextualOverrides = [];
  }

  setOverride(word: string, entry: ZhOverrideEntry): void {
    if (entry.context && entry.context.includes(word) && entry.pinyin) {
      this.#contextualOverrides.push({
        word,
        context: entry.context,
        pinyin: entry.pinyin,
        gloss: entry.gloss,
      });
    } else {
      this.#overrides.set(word, entry);
    }
  }

  /**
   * Match context-anchored AI corrections and multi-char polyphone phrases directly against the
   * full text BEFORE Jieba splits them (e.g. so "少时" in "人见其少时" is never split into
   * isolated "少" shǎo + "时" shí).
   */
  matchContextual(text: string, rankCutoff: number): GlossOccurrence[] {
    if (!text) return [];
    const covered = new Uint8Array(text.length);
    const matches: GlossOccurrence[] = [];

    const isSpanFree = (start: number, end: number): boolean => {
      for (let i = start; i < end; i++) {
        if (covered[i]) return false;
      }
      return true;
    };
    const markCovered = (start: number, end: number): void => {
      for (let i = start; i < end; i++) covered[i] = 1;
    };

    // 1. Highest priority: context-anchored AI overrides (instance + global cache)
    const contextualList = [...this.#contextualOverrides, ...aiContextualCache].sort(
      (a, b) => b.context.length - a.context.length || b.word.length - a.word.length,
    );
    for (const item of contextualList) {
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const ctxIdx = text.indexOf(item.context, searchFrom);
        if (ctxIdx === -1) break;
        const wordRel = item.context.indexOf(item.word);
        if (wordRel !== -1) {
          const start = ctxIdx + wordRel;
          const end = start + item.word.length;
          if (isSpanFree(start, end)) {
            markCovered(start, end);
            matches.push({
              start,
              end,
              word: item.word,
              gloss: formatZhGloss(item.pinyin, item.gloss),
            });
          }
        }
        searchFrom = ctxIdx + item.context.length;
      }
    }

    // 2. Multi-char AI word overrides without context
    const aiPhrases = new Map<string, ZhOverrideEntry>();
    for (const [w, e] of aiCorrectionCache.entries()) {
      if (w.length >= 2) aiPhrases.set(w, e);
    }
    for (const [w, e] of this.#overrides.entries()) {
      if (w.length >= 2) aiPhrases.set(w, e);
    }
    const sortedAiPhrases = [...aiPhrases.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [word, entry] of sortedAiPhrases) {
      const gloss = formatZhGloss(
        entry.pinyin ?? pinyin(word, { toneType: 'symbol', type: 'string' }),
        entry.gloss,
      );
      if (!gloss) continue;
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(word, searchFrom);
        if (idx === -1) break;
        const end = idx + word.length;
        if (isSpanFree(idx, end)) {
          markCovered(idx, end);
          matches.push({ start: idx, end, word, gloss });
        }
        searchFrom = end;
      }
    }

    // 3. Built-in multi-char Classical + Modern polyphone dictionary (longest-first)
    for (const [phrase, py] of BUILTIN_PHRASES_SORTED) {
      if (phrase.length < 2) continue;
      if (!isDifficult(getZhRank(phrase), rankCutoff)) continue;
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(phrase, searchFrom);
        if (idx === -1) break;
        const end = idx + phrase.length;
        if (isSpanFree(idx, end)) {
          markCovered(idx, end);
          matches.push({ start: idx, end, word: phrase, gloss: py });
        }
        searchFrom = end;
      }
    }

    return matches.sort((a, b) => a.start - b.start);
  }

  lookup(word: string): GlossEntry | null {
    if (!word || !/[\u4e00-\u9fa5]/.test(word)) return null;

    const rank = getZhRank(word);
    const override = this.#overrides.get(word) ?? aiCorrectionCache.get(word);

    // 1. Check AI override cache
    if (override) {
      return {
        rank,
        gloss: override.gloss ?? '',
        pinyin: override.pinyin ?? pinyin(word, { toneType: 'symbol', type: 'string' }),
      };
    }

    // 2. Check built-in standard polyphone dictionary
    const dictPinyin = BUILTIN_POLYPHONE_DICT[word];
    if (dictPinyin) {
      return {
        rank,
        gloss: '',
        pinyin: dictPinyin,
      };
    }

    // 3. Fallback to pinyin-pro with surname/polyphone awareness
    const py = pinyin(word, { toneType: 'symbol', type: 'string', multiple: false });
    if (!py) return null;

    return {
      rank,
      gloss: '',
      pinyin: py,
    };
  }
}

/** Split long Chinese chapters into ~3500-char chunks at natural sentence/paragraph breaks. */
function splitIntoChunks(text: string, maxChunkSize = 3500, maxChunks = 6): string[] {
  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length && chunks.length < maxChunks) {
    let end = Math.min(offset + maxChunkSize, text.length);
    if (end < text.length) {
      const slice = text.slice(offset, end);
      const lastBreak = Math.max(
        slice.lastIndexOf('\n'),
        slice.lastIndexOf('。'),
        slice.lastIndexOf('！'),
        slice.lastIndexOf('？'),
      );
      if (lastBreak > maxChunkSize * 0.5) {
        end = offset + lastBreak + 1;
      }
    }
    const chunk = text.slice(offset, end).trim();
    if (chunk) chunks.push(chunk);
    offset = end;
  }
  return chunks;
}

/**
 * Asynchronously review section text using the user's configured AI model
 * to correct polyphone pinyin & rare word glosses (with special focus on Classical Chinese / 文言文).
 */
export async function correctSectionWithAI(
  text: string,
  source: DynamicZhPinyinSource,
  getAIProviderFn?: () =>
    | {
        streamChat?(
          messages: Array<{ role: string; content: string }>,
          systemPrompt: string,
        ): AsyncGenerator<string>;
      }
    | unknown,
): Promise<void> {
  if (!text || !getAIProviderFn) return;
  try {
    const provider = getAIProviderFn();
    if (!provider) return;

    // Apply existing cached AI corrections first
    for (const [word, entry] of aiCorrectionCache.entries()) {
      source.setOverride(word, entry);
    }

    const chatProvider = provider as {
      streamChat?(
        messages: Array<{ role: string; content: string }>,
        systemPrompt: string,
      ): AsyncGenerator<string>;
    };
    if (!chatProvider || typeof chatProvider.streamChat !== 'function') return;

    const systemPrompt =
      '你是国家级古籍文献与汉语音韵审音专家，精通文言文破读、通假字读音、古代人名地名官职读音及现代汉语多音字审音。你只输出纯 JSON 数组，不输出任何解释或 Markdown 标记。';

    const chunks = splitIntoChunks(text, 3500, 6);
    for (const chunk of chunks) {
      const prompt = `请严格结合上下文语境（特别是文言文/古籍语境），全面排查以下文本中容易被常规拼音引擎标错的多音字、文言破读字、通假字、古人名/地名/官职名及生僻字：
重点关注以下几类易错读音：
1. 文言破读/词性变读：如「人见其少时」「少壮」的「少」作年少解，必读 shào（非 shǎo）；「好学/好古/好恶」的「好」读 hào、「恶」读 wù；「乐山/乐水」的「乐」读 yào；「王天下」的「王」读 wàng；「语之」的「语」读 yù；「遗之」的「遗」读 wèi；「弱冠/冠礼」的「冠」读 guàn；「千乘」的「乘」读 shèng；「反省/自省/省察」的「省」读 xǐng；「发而皆中节」的「中」读 zhòng；「长者/长幼」的「长」读 zhǎng。
2. 通假字读音：如「不亦说乎」的「说」读 yuè；「知」通「智」读 zhì；「女」通「汝」读 rǔ。
3. 古代地名/人名/官职：如「会稽」读 kuài jī、「大夫」读 dài fu、「单于」读 chán yú、「可汗」读 kè hán。
4. 现代多音词：如「会计」kuài jì、「行业」háng yè、「银行」yín háng、「重要」zhòng yào、「重复」chóng fù。

请返回纯 JSON 数组，每条必须包含原文中 3~8 字的上下文短语 \`context\` 以精准定位（避免误改同章节其他不同读音的同字）：
[{"word": "少", "context": "人见其少时", "pinyin": "shào", "gloss": "年少"}]
如果无需要纠正的字词，直接返回 []。

文本内容：
"${chunk}"`;

      let outputText = '';
      for await (const piece of chatProvider.streamChat(
        [{ role: 'user', content: prompt }],
        systemPrompt,
      )) {
        outputText += piece;
      }

      const jsonMatch = outputText.match(/\[[\s\S]*\]/);
      if (!jsonMatch) continue;

      let items: unknown;
      try {
        items = JSON.parse(jsonMatch[0]);
      } catch {
        continue;
      }
      if (!Array.isArray(items)) continue;

      for (const raw of items) {
        const item = raw as { word?: string; context?: string; pinyin?: string; gloss?: string };
        if (!item?.word || (!item.pinyin && !item.gloss)) continue;
        const entry: ZhOverrideEntry = {
          pinyin: item.pinyin?.trim(),
          gloss: item.gloss?.trim(),
          context: item.context?.trim(),
        };
        if (entry.context && entry.context.includes(item.word) && entry.pinyin) {
          const exists = aiContextualCache.some(
            (c) => c.word === item.word && c.context === entry.context,
          );
          if (!exists) {
            aiContextualCache.push({
              word: item.word,
              context: entry.context,
              pinyin: entry.pinyin,
              gloss: entry.gloss,
            });
          }
        } else {
          aiCorrectionCache.set(item.word, entry);
        }
        source.setOverride(item.word, entry);
      }
    }
  } catch (err) {
    console.error('[wordlens] AI pinyin correction error:', err);
    throw err;
  }
}
