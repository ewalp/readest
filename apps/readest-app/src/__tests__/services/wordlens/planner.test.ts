import { describe, it, expect } from 'vitest';
import { planGlosses } from '@/services/wordlens/planner';
import { GlossIndex } from '@/services/wordlens/glossIndex';
import {
  CLASSICAL_POLYPHONE_DICT,
  DynamicZhPinyinSource,
  correctSectionWithAI,
} from '@/services/wordlens/zhPinyinSource';
import { applyGlosses, buildSectionTextModel, clearGlosses } from '@/app/reader/utils/wordlensRuby';
import { getRankCutoff } from '@/services/wordlens/difficulty';
import type { GlossSource, GlossEntry, GlossIndexData } from '@/services/wordlens/types';
import zhEnFixture from '../../fixtures/wordlens/zh-en.fixture.json';

const source: GlossSource = {
  lookup(word) {
    const table: Record<string, GlossEntry> = {
      cryptic: { rank: 18000, gloss: '晦涩的' },
      running: { rank: 312, gloss: '跑' },
      the: { rank: 1, gloss: '这' },
      斟酌: { rank: 9000, gloss: 'to consider' },
    };
    return table[word.toLowerCase()] ?? table[word] ?? null;
  },
};

describe('planGlosses (English)', () => {
  it('glosses words at/above the cutoff with correct offsets', () => {
    const text = 'A cryptic note.';
    const occ = planGlosses(text, source, { sourceLang: 'en', rankCutoff: 7000 });
    expect(occ).toEqual([{ start: 2, end: 9, word: 'cryptic', gloss: '晦涩的' }]);
    expect(text.slice(2, 9)).toBe('cryptic');
  });
  it('skips words below the cutoff', () => {
    const occ = planGlosses('the cryptic', source, { sourceLang: 'en', rankCutoff: 7000 });
    expect(occ.map((o) => o.word)).toEqual(['cryptic']);
  });
  it('respects the per-call occurrence cap', () => {
    const occ = planGlosses('cryptic cryptic cryptic', source, {
      sourceLang: 'en',
      rankCutoff: 7000,
      maxOccurrences: 2,
    });
    expect(occ).toHaveLength(2);
  });
});

describe('planGlosses (Chinese)', () => {
  it('uses the injected segmenter and locates segments by cursor', () => {
    const text = '请你斟酌一下';
    const cutZh = (t: string) => ['请', '你', '斟酌', '一下'].filter((w) => t.includes(w));
    const occ = planGlosses(text, source, {
      sourceLang: 'zh',
      rankCutoff: 7000,
      cutZh,
    });
    expect(occ).toEqual([{ start: 2, end: 4, word: '斟酌', gloss: 'to consider' }]);
    expect(text.slice(2, 4)).toBe('斟酌');
  });

  it('formats gloss with pinyin when available in entry', () => {
    const pinyinSource: GlossSource = {
      lookup(word) {
        if (word === '饕餮') return { rank: 15000, gloss: '传说中的凶兽', pinyin: 'tāo tiè' };
        return null;
      },
    };
    const text = '遇到饕餮';
    const cutZh = () => ['遇到', '饕餮'];
    const occ = planGlosses(text, pinyinSource, {
      sourceLang: 'zh',
      rankCutoff: 7000,
      cutZh,
    });
    expect(occ).toEqual([{ start: 2, end: 4, word: '饕餮', gloss: 'tāo tiè · 传说中的凶兽' }]);
  });
});

describe('planGlosses derivational reduction (English source)', () => {
  // A derived word inherits its base's (lower) rank when the base exists and
  // their glosses share meaning — so it drops below the cutoff and isn't hinted.
  const derv: GlossSource = {
    lookup(word) {
      const table: Record<string, GlossEntry> = {
        lazily: { rank: 16150, gloss: '懒洋洋地' },
        lazy: { rank: 6238, gloss: '懒惰的, 怠惰的' },
        // hardly is artificially rare here to prove the gloss-overlap gate (not rank) keeps it.
        hardly: { rank: 16000, gloss: '几乎不' },
        hard: { rank: 438, gloss: '坚硬的, 硬的' },
        ahem: { rank: 24471, gloss: 'interj. 呃哼' },
      };
      return table[word.toLowerCase()] ?? null;
    },
  };
  const cutoff = 14000; // ~C1

  it('suppresses a transparent derivation whose base is known (lazily ⇐ lazy)', () => {
    expect(planGlosses('lazily', derv, { sourceLang: 'en', rankCutoff: cutoff })).toEqual([]);
  });

  it('keeps a drifted derivation even when its base is common (hardly ≠ hard)', () => {
    const occ = planGlosses('hardly', derv, { sourceLang: 'en', rankCutoff: cutoff });
    expect(occ.map((o) => o.word)).toEqual(['hardly']);
  });

  it('cleans the displayed gloss (strips interj., keeps first sense)', () => {
    const occ = planGlosses('ahem', derv, { sourceLang: 'en', rankCutoff: cutoff });
    expect(occ[0]?.gloss).toBe('呃哼');
  });

  it('suppresses a derivation whose definition mentions the base word (thickly ⇐ thick)', () => {
    // en-en: glosses are definitions, so the base/derived glosses rarely share a word —
    // but "thickly"'s definition literally contains "thick", a transparent derivation.
    const enen: GlossSource = {
      lookup(word) {
        const table: Record<string, GlossEntry> = {
          thickly: { rank: 15000, gloss: 'in a thick manner' },
          thick: { rank: 1000, gloss: 'of great width' },
        };
        return table[word.toLowerCase()] ?? null;
      },
    };
    expect(
      planGlosses('thickly', enen, { sourceLang: 'en', rankCutoff: cutoff, monolingual: true }),
    ).toEqual([]);
  });
});

describe('planGlosses against a zh-en fixture', () => {
  // Decoupled from the shipping data/wordlens/zh-en.json: the committed pack is
  // (re)generated from real corpora, so the test owns its ranks via a fixture.
  const data = zhEnFixture as GlossIndexData;
  const index = GlossIndex.fromData(data);

  // A real headword from the committed starter set + its rank.
  const word = '斟酌';
  const entry = data.entries[word]!;
  // Stub segmenter that segments the starter word out of the sentence.
  const cutZh = (t: string) => ['请', '你', word, '一下'].filter((w) => t.includes(w));
  const text = `请你${word}一下`;

  it('glosses the fixture word at a beginner level (A1 => most hints, low cutoff)', () => {
    const occ = planGlosses(text, index, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1), // A1
      cutZh,
    });
    expect(occ.map((o) => o.word)).toContain(word);
    expect(occ.find((o) => o.word === word)?.gloss).toBe(entry.g);
  });

  it('does NOT gloss it at an advanced level (C2 => fewest hints, high cutoff)', () => {
    const cutoff = getRankCutoff('zh', 6); // C2
    // Guard: the fixture word must sit below the C2 cutoff for this to be meaningful.
    expect(entry.r).toBeLessThan(cutoff);
    const occ = planGlosses(text, index, { sourceLang: 'zh', rankCutoff: cutoff, cutZh });
    expect(occ.map((o) => o.word)).not.toContain(word);
  });
});

describe('Classical Chinese (文言文) polyphone & contextual AI overrides', () => {
  it('maintains 1-to-1 character-to-syllable alignment for every CLASSICAL_POLYPHONE_DICT entry', () => {
    for (const [phrase, py] of Object.entries(CLASSICAL_POLYPHONE_DICT)) {
      const charCount = Array.from(phrase).length;
      const syllableCount = py.trim().split(/\s+/).length;
      expect(syllableCount, `Syllable mismatch for "${phrase}": "${py}"`).toBe(charCount);
    }
  });

  it('annotates 漫不省究 as màn bù xǐng jiū (never shěng) across all CEFR levels, plus novel [副+不+省] collocations', () => {
    const src = new DynamicZhPinyinSource();
    // Test even at C2 (highest difficulty cutoff = 24000)
    const occC2 = planGlosses('学者于此漫不省究，终不省记，竟莫省记。', src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 6),
      cutZh: (t) => Array.from(t),
    });
    expect(occC2.find((o) => o.word === '漫不省究')?.gloss).toBe('màn bù xǐng jiū');
    expect(occC2.find((o) => o.word === '不省')?.gloss).toBe('bù xǐng');
    // Novel open-ended collocation "竟莫省记" (not in fixed dict) caught by grammatical pattern rule
    const novelXing = occC2.find((o) => o.word === '省' && o.start > 12);
    expect(novelXing?.gloss).toBe('xǐng');
  });

  it('accurately disambiguates core Classical Chinese textbook & 传习录 polyphones', () => {
    const src = new DynamicZhPinyinSource();
    const sample =
      '人见其少时，先生少孤，先生少游。如恶恶臭，如好好色。孝弟也者，其为仁之本与！古之士大夫句读之不知，稽首会稽。';
    const occ = planGlosses(sample, src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 4),
      cutZh: (t) => Array.from(t),
    });
    const map = new Map(occ.map((o) => [o.word, o.gloss]));
    expect(map.get('人见其少时')).toBe('rén jiàn qí shào shí');
    expect(map.get('少孤')).toBe('shào gū');
    expect(occ.find((o) => o.word === '少' && o.start === sample.indexOf('少游'))?.gloss).toBe(
      'shào',
    );
    expect(map.get('如恶恶臭')).toBe('rú wù è xiù');
    expect(map.get('如好好色')).toBe('rú hào hǎo sè');
    expect(map.get('孝弟')).toBe('xiào tì');
    expect(map.get('其为仁之本与')).toBe('qí wéi rén zhī běn yú');
    expect(map.get('士大夫')).toBe('shì dà fū');
    expect(map.get('句读')).toBe('jù dòu');
    expect(map.get('稽首')).toBe('qǐ shǒu');
    expect(map.get('会稽')).toBe('kuài jī');

    const chuanxilu =
      '躯壳起念，默坐澄心，着实用功，痛自省责。博闻强识，法家拂士，日知其所亡。';
    const occ2 = planGlosses(chuanxilu, src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 6),
      cutZh: (t) => Array.from(t),
    });
    const map2 = new Map(occ2.map((o) => [o.word, o.gloss]));
    expect(map2.get('躯壳')).toBe('qū qiào');
    expect(map2.get('默坐澄心')).toBe('mò zuò chéng xīn');
    expect(map2.get('着实')).toBe('zhuó shí');
    expect(map2.get('痛自省责')).toBe('tòng zì xǐng zé');
    expect(map2.get('博闻强识')).toBe('bó wén qiáng zhì');
    expect(map2.get('法家拂士')).toBe('fǎ jiā bì shì');
    expect(map2.get('日知其所亡')).toBe('rì zhī qí suǒ wú');

    // 王阳明心学 / 左传：蒯瞆 / 蒯聩 (kuǎi kuì) & 蒯瞆既还 (huán) vs modern 还是 (hái)
    const kuaiSample = '蒯瞆既还，蒯聩乃还，他还是没回来。';
    const occ3 = planGlosses(kuaiSample, src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
      cutZh: (t) => Array.from(t),
    });
    const map3 = new Map(occ3.map((o) => [o.word, o.gloss]));
    expect(map3.get('蒯瞆')).toBe('kuǎi kuì');
    expect(map3.get('蒯聩')).toBe('kuǎi kuì');
    expect(map3.get('既还')).toBe('jì huán');
    expect(map3.get('乃还')).toBe('nǎi huán');
    // Modern "还是" must stay hái (not polluted by Classical huán rules!)
    const modernHai = occ3.find((o) => o.word === '还' && o.start === kuaiSample.indexOf('还是'));
    expect(modernHai?.gloss).toBe('hái');
  });

  it('preserves full-sentence polyphone disambiguation even when Jieba splits words into single characters', () => {
    const src = new DynamicZhPinyinSource();
    const occ = planGlosses('长大后他当了银行行长', src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
      cutZh: (t) => Array.from(t),
    });
    expect(occ.find((o) => o.start === 0 && o.word === '长')?.gloss).toBe('zhǎng');
  });

  it('recovers full Chinese text for AI correction after unwrapping existing <ruby class="wl-gloss"> tags', async () => {
    const doc = document.implementation.createHTMLDocument('test');
    doc.body.innerHTML = '<p>人见其少时，漫不省究。</p>';
    const src = new DynamicZhPinyinSource();
    const initialModel = buildSectionTextModel(doc);
    const initialOcc = planGlosses(initialModel.text, src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
    });
    applyGlosses(doc, initialModel, initialOcc);
    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);

    // Without clearGlosses first, buildSectionTextModel skips <ruby> nodes!
    // Unwrapping first must restore 100% of the Chinese text for AI review:
    clearGlosses(doc, true);
    const cleanModel = buildSectionTextModel(doc);
    expect(cleanModel.text).toBe('人见其少时，漫不省究。');

    let receivedPrompt = '';
    const count = await correctSectionWithAI(cleanModel.text, src, () => ({
      async *streamChat(messages: Array<{ role: string; content: string }>) {
        receivedPrompt = messages[0]?.content ?? '';
        yield '[{"word":"省究","context":"漫不省究","pinyin":"xǐng jiū","gloss":"省察穷究"}]';
      },
    }));
    expect(receivedPrompt).toContain('漫不省究[màn bù xǐng jiū]');
    expect(count).toBe(1);
  });

  it('applies context-anchored AI override without polluting other occurrences of the same character', () => {
    const src = new DynamicZhPinyinSource();
    src.setOverride('少', { context: '其少也', pinyin: 'shào', gloss: '年少' });
    const occ = planGlosses('其少也，不知多少。', src, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
      cutZh: (t) => Array.from(t),
    });
    const firstShao = occ.find((o) => o.start === 1 && o.word === '少');
    const secondShao = occ.find((o) => o.start === 7 && o.word === '少');
    expect(firstShao?.gloss).toBe('shào · 年少');
    expect(secondShao?.gloss).toBe('shǎo');
  });

  it('rejects hallucinated AI items with mismatched syllable counts and emits valid patches via onCorrections', async () => {
    const src = new DynamicZhPinyinSource();
    let patches: Array<{ word: string; context?: string; gloss: string }> = [];
    const count = await correctSectionWithAI(
      '家住安徽六安，请大夫来看病。',
      src,
      () => ({
        async *streamChat() {
          yield JSON.stringify([
            { word: '六安', context: '安徽六安', pinyin: 'lù ān' },
            { word: '大夫', context: '请大夫来看病', pinyin: 'dài fu', gloss: '医生' },
            // Hallucinated mismatch: 2 chars with 3 syllables -> must be rejected
            { word: '看病', context: '来看病', pinyin: 'kàn bìng le' },
          ]);
        },
      }),
      {
        onCorrections: (items) => {
          patches = items;
        },
      },
    );
    expect(count).toBe(2);
    expect(patches).toEqual([
      { word: '六安', context: '安徽六安', gloss: 'lù ān' },
      { word: '大夫', context: '请大夫来看病', gloss: 'dài fu · 医生' },
    ]);
  });

  it('isolates persisted AI overrides per bookHash so Classical overrides never leak into Modern books', async () => {
    const srcA = new DynamicZhPinyinSource(undefined, 'bookA-open1');
    await correctSectionWithAI(
      '古之大夫也。',
      srcA,
      () => ({
        async *streamChat() {
          yield JSON.stringify([{ word: '大夫', pinyin: 'dà fū', gloss: '古官职' }]);
        },
      }),
      { bookKey: 'bookA-open1' },
    );

    // Re-opening Book A with a new suffix sees Book A's AI override
    const srcAReopen = new DynamicZhPinyinSource(undefined, 'bookA-open2');
    const occA = planGlosses('古之大夫也。', srcAReopen, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
    });
    expect(occA.find((o) => o.word === '大夫')?.gloss).toBe('dà fū · 古官职');

    // Opening Book B (modern book) MUST NOT inherit Book A's override
    const srcB = new DynamicZhPinyinSource(undefined, 'bookB-open1');
    const occB = planGlosses('请大夫来看病。', srcB, {
      sourceLang: 'zh',
      rankCutoff: getRankCutoff('zh', 1),
    });
    expect(occB.find((o) => o.word === '大夫')?.gloss).not.toBe('dà fū · 古官职');
  });
});
