import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';

// Mock the pack loader: it's the boundary we assert the gate reaches. Resolving
// null lets refreshSectionGlosses bail right after the await (no DOM work).
vi.mock('@/services/wordlens/glossPacks', () => ({
  loadGlossIndex: vi.fn().mockResolvedValue(null),
}));

// The en-zh pack is Simplified; a Traditional hint converts glosses through the
// bundled OpenCC tables. Stub the WASM so the variant chosen is observable.
vi.mock('@/utils/simplecc', () => ({
  initSimpleCC: vi.fn().mockResolvedValue(undefined),
  runSimpleCC: vi.fn((text: string, variant: string) => `${variant}:${text}`),
}));

import {
  refreshSectionGlosses,
  invalidateSectionGlossCache,
} from '@/app/reader/utils/wordlensSection';
import {
  applyGlosses,
  applyGlossesAsync,
  buildSectionTextModel,
  clearGlosses,
  extractCleanSectionText,
  patchGlossesInPlace,
} from '@/app/reader/utils/wordlensRuby';
import { toStableBookHash } from '@/services/wordlens/wordlensDB';
import { loadGlossIndex } from '@/services/wordlens/glossPacks';
import type { GlossIndex } from '@/services/wordlens/glossIndex';
import { runSimpleCC } from '@/utils/simplecc';

const mockedLoad = vi.mocked(loadGlossIndex);
const mockedConvert = vi.mocked(runSimpleCC);

const viewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({
    wordLensEnabled: true,
    wordLensLevel: 3,
    wordLensHintLang: '',
    ...overrides,
  }) as unknown as ViewSettings;

const ctx = (overrides: Record<string, unknown> = {}) => ({
  appService: {} as unknown as AppService,
  bookLang: 'en',
  appLang: 'en',
  allowDownload: false,
  ...overrides,
});

beforeEach(() => {
  mockedLoad.mockClear();
  mockedLoad.mockResolvedValue(null);
  mockedConvert.mockClear();
});

describe('refreshSectionGlosses gating', () => {
  it('loads an en-en index when book and hint are both English (same-language allowed)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    await refreshSectionGlosses(doc, viewSettings({ wordLensHintLang: 'en' }), ctx());
    expect(mockedLoad).toHaveBeenCalledWith(
      expect.anything(),
      'en',
      'en',
      expect.objectContaining({ allowDownload: false }),
    );
  });

  it('resolves a same-language hint from the app locale when no hint is set', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    // hint falls back to appLang ('en'); source is also 'en' → still allowed.
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'en' }));
    expect(mockedLoad).toHaveBeenCalledWith(expect.anything(), 'en', 'en', expect.anything());
  });

  it('does not load when no hint can be resolved (no app locale, no selection)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: '' }));
    expect(mockedLoad).not.toHaveBeenCalled();
  });
});

describe('refreshSectionGlosses Traditional Chinese hints', () => {
  // A fake en-zh index: one difficult word with a Simplified gloss.
  const enZh = {
    lookup: (word: string) =>
      word.toLowerCase() === 'computer' ? { rank: 99999, gloss: '电脑' } : null,
  } as unknown as GlossIndex;

  const glossOf = async (hintLang: string, appLang = 'en') => {
    mockedLoad.mockResolvedValue(enZh);
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The computer</p>';
    await refreshSectionGlosses(
      doc,
      viewSettings({ wordLensHintLang: hintLang }),
      ctx({ appLang }),
    );
    return doc.querySelector('ruby.wl-gloss > rt')?.textContent ?? null;
  };

  it('keeps the Simplified gloss for zh-CN', async () => {
    expect(await glossOf('zh-CN')).toBe('电脑');
    expect(mockedConvert).not.toHaveBeenCalled();
  });

  it('converts with the Taiwan phrase table for zh-TW (same en-zh pack)', async () => {
    expect(await glossOf('zh-TW')).toBe('s2twp:电脑');
    expect(mockedLoad).toHaveBeenCalledWith(expect.anything(), 'en', 'zh', expect.anything());
  });

  it('converts with the Hong Kong table for zh-HK and plain s2t for zh-Hant', async () => {
    expect(await glossOf('zh-HK')).toBe('s2hk:电脑');
    expect(await glossOf('zh-Hant')).toBe('s2t:电脑');
  });

  it('honours the Traditional app locale when the hint is Auto', async () => {
    expect(await glossOf('', 'zh-TW')).toBe('s2twp:电脑');
    expect(await glossOf('', 'zh-Hant-TW')).toBe('s2twp:电脑'); // Android / iOS locale shape
    expect(await glossOf('', 'zh-Hans-CN')).toBe('电脑');
  });
});

describe('refreshSectionGlosses vocabulary marks (#6613)', () => {
  const marks = (learning: [string, string | undefined][], mastered: string[] = []) => ({
    learning: new Map(learning),
    mastered: new Set(mastered),
  });
  const render = async (vs: ViewSettings, extra: Record<string, unknown>) => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    await refreshSectionGlosses(doc, vs, ctx({ appLang: 'zh-CN', ...extra }));
    return [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);
  };

  it('hints a Learning word with a saved hint even when no pack is available', async () => {
    mockedLoad.mockResolvedValue(null);
    expect(await render(viewSettings(), { vocabulary: marks([['nemo', '尼莫']]) })).toEqual([
      '尼莫',
    ]);
  });

  it('draws nothing when Word Lens is off', async () => {
    const vs = viewSettings({ wordLensEnabled: false });
    expect(await render(vs, { vocabulary: marks([['nemo', '尼莫']]) })).toEqual([]);
    expect(mockedLoad).not.toHaveBeenCalled();
  });

  // Marking a word can start a refresh; a reader may select text while the pack
  // index loads, and drawing hints then would close the dictionary popup.
  const selectDuringLoad = (doc: Document) => {
    const fake = { isCollapsed: true, rangeCount: 0 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);
    mockedLoad.mockImplementation(async () => {
      fake.isCollapsed = false;
      fake.rangeCount = 1;
      return null;
    });
    return () => {
      fake.isCollapsed = true;
      doc.dispatchEvent(new Event('selectionchange'));
    };
  };
  const hintsIn = (doc: Document) =>
    [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);

  it('waits to draw hints when a selection starts while the pack loads', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const clearSelection = selectDuringLoad(doc);
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual([]);
    clearSelection();
    expect(hintsIn(doc)).toEqual(['尼莫']);
  });

  it('leaves drawn hints alone until a live selection clears', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    const fake = { isCollapsed: false, rangeCount: 1 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);
    const off = viewSettings({ wordLensEnabled: false });
    await refreshSectionGlosses(doc, off, ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    fake.isCollapsed = true;
    doc.dispatchEvent(new Event('selectionchange'));
    await vi.waitFor(() => expect(hintsIn(doc)).toEqual([]));
  });

  it('drops a waiting draw once a newer refresh has run', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const clearSelection = selectDuringLoad(doc);
    const vocabulary = marks([['nemo', '尼莫']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    const off = viewSettings({ wordLensEnabled: false });
    await refreshSectionGlosses(doc, off, ctx({ appLang: 'zh-CN', vocabulary }));
    clearSelection();
    expect(hintsIn(doc)).toEqual([]);
  });

  it('hints a Learning phrase inside one text node (#7325)', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The matter is decreed, Divine aid is at hand.</p>';
    const vocabulary = marks([['matter is decreed', 'test']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(doc.querySelector('ruby.wl-gloss')?.firstChild?.textContent).toBe('matter is decreed');
  });

  it('keeps the word hints of a phrase split across inline markup', async () => {
    const pack = {
      lookup: (w: string) =>
        w.toLowerCase() === 'cryptic' ? { rank: 99999, gloss: '晦涩' } : null,
    } as unknown as GlossIndex;
    mockedLoad.mockResolvedValue(pack);
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>A cryptic <i>note</i>.</p>';
    const vocabulary = marks([['cryptic note', '密信']]);
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(hintsIn(doc)).toEqual(['晦涩']);
  });

  it('skips a Mastered word the pack would hint', async () => {
    const pack = {
      lookup: (w: string) => (w.toLowerCase() === 'smiled' ? { rank: 99999, gloss: '笑' } : null),
    } as unknown as GlossIndex;
    mockedLoad.mockResolvedValue(pack);
    expect(await render(viewSettings(), {})).toEqual(['笑']);
    expect(await render(viewSettings(), { vocabulary: marks([], ['smiled']) })).toEqual([]);
  });

  // A hint drawn or removed reflows the page under the highlights drawn on it,
  // and nothing else tells the reader to redraw them: the section keeps its size.
  it('reports each refresh that draws or removes hints', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const onGlossesChanged = vi.fn();
    const refresh = (vocabulary: ReturnType<typeof marks>) =>
      refreshSectionGlosses(
        doc,
        viewSettings(),
        ctx({ appLang: 'zh-CN', vocabulary, onGlossesChanged }),
      );

    await refresh(marks([['nemo', '尼莫']]));
    expect(hintsIn(doc)).toEqual(['尼莫']);
    expect(onGlossesChanged).toHaveBeenCalledTimes(1);

    onGlossesChanged.mockClear();
    await refresh(marks([], ['nemo']));
    expect(hintsIn(doc)).toEqual([]);
    expect(onGlossesChanged).toHaveBeenCalledTimes(1);

    onGlossesChanged.mockClear();
    await refresh(marks([], ['nemo']));
    expect(onGlossesChanged).not.toHaveBeenCalled();
  });
});

describe('whenSelectionClears', () => {
  // Re-rendering hints unwraps <ruby> around the selected word, which collapses
  // the selection and closes the dictionary popup the reader is using.
  it('runs at once without a selection, otherwise after it collapses', async () => {
    const { whenSelectionClears } = await import('@/app/reader/utils/wordlensSection');
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>Captain Nemo smiled.</p>';
    const run = vi.fn();
    const fake = { isCollapsed: false, rangeCount: 1 };
    vi.spyOn(doc, 'getSelection').mockReturnValue(fake as unknown as Selection);

    whenSelectionClears(doc, run);
    expect(run).not.toHaveBeenCalled();
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).not.toHaveBeenCalled();
    fake.isCollapsed = true;
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(new Event('selectionchange'));
    expect(run).toHaveBeenCalledTimes(1);

    const now = vi.fn();
    whenSelectionClears(doc, now);
    expect(now).toHaveBeenCalledTimes(1);
  });
});

// The reader refreshes the hints of every loaded section after each section
// load, with Word Lens on or off. Clearing then joined the text nodes of the
// whole section every time, which in Readest Lite is a walk over every node
// of every loaded section.
describe('clearing hints', () => {
  it('leaves a section without hints untouched', async () => {
    const doc = document.implementation.createHTMLDocument('t');
    const p = doc.createElement('p');
    p.append(doc.createTextNode('Captain '), doc.createTextNode('Nemo smiled.'));
    doc.body.append(p);
    await refreshSectionGlosses(doc, viewSettings({ wordLensEnabled: false }), ctx());
    expect(p.childNodes.length).toBe(2);
  });

  it('hints a word split across adjacent text nodes when Word Lens is on', async () => {
    // A translation's unwrapped tags leave its text in adjacent text nodes.
    const doc = document.implementation.createHTMLDocument('t');
    const p = doc.createElement('p');
    p.append(doc.createTextNode('Captain Ne'), doc.createTextNode('mo smiled.'));
    doc.body.append(p);
    const vocabulary = { learning: new Map([['nemo', '尼莫']]), mastered: new Set<string>() };
    await refreshSectionGlosses(doc, viewSettings(), ctx({ appLang: 'zh-CN', vocabulary }));
    expect(doc.querySelector('ruby.wl-gloss > rt')?.textContent).toBe('尼莫');
  });

  it('joins the text a hint split back into one node', () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>The quick fox</p>';
    const p = doc.querySelector('p')!;
    applyGlosses(doc, buildSectionTextModel(doc), [
      { start: 4, end: 9, word: 'quick', gloss: '敏捷' },
    ]);
    expect(p.childNodes.length).toBe(3);
    clearGlosses(doc);
    expect(p.childNodes.length).toBe(1);
    expect(p.textContent).toBe('The quick fox');
  });
});

describe('Chinese built-in pinyin fast path, stable bookKey cache, and async chunking', () => {
  it('strips per-open random bookKey suffix so caches survive closing and re-entering a book', () => {
    expect(toStableBookHash('8f9a1b2c3d4e-X7kP9q')).toBe('8f9a1b2c3d4e');
    expect(toStableBookHash('8f9a1b2c3d4e-M2nL5r')).toBe('8f9a1b2c3d4e');
    expect(toStableBookHash('8f9a1b2c3d4e')).toBe('8f9a1b2c3d4e');
  });

  it('renders Classical Chinese pinyin directly without blocking on overseas CDN manifest fetch', async () => {
    const doc = document.implementation.createHTMLDocument('zh-fast');
    doc.body.innerHTML = '<p>人见其少时，漫不省究，躯壳执着。</p>';
    await refreshSectionGlosses(
      doc,
      viewSettings({ wordLensLevel: 3, wordLensHintLang: '' }),
      ctx({ bookKey: 'wangyangming-open1', bookLang: 'zh-CN', appLang: 'zh-CN' }),
    );
    // Must NEVER touch loadGlossIndex (cdn.readest.com) for zh -> zh
    expect(mockedLoad).not.toHaveBeenCalled();
    const rubies = [...doc.querySelectorAll('ruby.wl-gloss')].map((r) => {
      const rt = r.querySelector('rt')?.textContent ?? '';
      const base = (r.textContent ?? '').slice(0, (r.textContent ?? '').length - rt.length);
      return `${base}:${rt}`;
    });
    expect(rubies).toContain('人见其少时:rén jiàn qí shào shí');
    expect(rubies).toContain('漫不省究:màn bù xǐng jiū');
    expect(rubies).toContain('躯壳:qū qiào');
  });

  it('streams >350 occurrences across animation frames in applyGlossesAsync without corrupting offsets', async () => {
    const doc = document.implementation.createHTMLDocument('async-chunk');
    const words = Array.from({ length: 420 }, (_, i) => `词${String(i).padStart(3, '0')}`);
    doc.body.innerHTML = `<p>${words.join(' ')}</p>`;
    const model = buildSectionTextModel(doc);
    const occurrences = words.map((w, idx) => {
      const start = idx * 5; // 4 chars + 1 space
      return { start, end: start + 4, word: w, gloss: `g${idx}` };
    });

    const finished = await applyGlossesAsync(doc, model, occurrences, () => true, 100, 0);
    expect(finished).toBe(true);
    const rubies = doc.querySelectorAll('ruby.wl-gloss');
    expect(rubies.length).toBe(420);
    expect(rubies[0]?.querySelector('rt')?.textContent).toBe('g0');
    expect(rubies[419]?.querySelector('rt')?.textContent).toBe('g419');
  });

  it('aborts applyGlossesAsync cleanly when superseded mid-chapter', async () => {
    const doc = document.implementation.createHTMLDocument('async-abort');
    const words = Array.from({ length: 200 }, (_, i) => `字${String(i).padStart(3, '0')}`);
    doc.body.innerHTML = `<p>${words.join(' ')}</p>`;
    const model = buildSectionTextModel(doc);
    const occurrences = words.map((w, idx) => ({
      start: idx * 5,
      end: idx * 5 + 4,
      word: w,
      gloss: `g${idx}`,
    }));

    let calls = 0;
    const finished = await applyGlossesAsync(
      doc,
      model,
      occurrences,
      () => {
        calls++;
        return calls === 1; // Allow initial batch, abort on first rAF frame
      },
      50,
      0,
    );
    expect(finished).toBe(false);
    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBe(50);
  });

  it('extracts clean plain text and patches matching <rt> tags in place without clearing existing rubies', () => {
    const doc = document.implementation.createHTMLDocument('inplace-patch');
    doc.body.innerHTML =
      '<p>请<ruby class="wl-gloss">大夫<rt>dà fū</rt></ruby>来看病。</p><p>古之<ruby class="wl-gloss">大夫<rt>dà fū</rt></ruby>也。</p>';

    // 1. Plain text extraction must NOT touch or remove any <ruby> tags
    expect(extractCleanSectionText(doc)).toBe('请大夫来看病。古之大夫也。');
    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBe(2);

    // 2. Context-scoped in-place patch updates ONLY the modern doctor occurrence
    const { patched, unmatched } = patchGlossesInPlace(doc, [
      { word: '大夫', context: '请大夫来看病', gloss: 'dài fu' },
      { word: '六安', context: '安徽六安', gloss: 'lù ān' },
    ]);
    expect(patched).toBe(1);
    expect(unmatched).toBe(1);
    const rts = [...doc.querySelectorAll('ruby.wl-gloss > rt')].map((rt) => rt.textContent);
    expect(rts).toEqual(['dài fu', 'dà fū']);
  });

  it('dedupes overlapping concurrent refreshSectionGlosses calls so docLoad/openBook/stabilized never cancel each other or wipe rubies', async () => {
    const doc = document.implementation.createHTMLDocument('concurrent-zh');
    doc.body.innerHTML = '<p>人见其少时，漫不省究，躯壳执着。</p>';
    const vs = viewSettings({ wordLensLevel: 3, wordLensHintLang: '' });
    const c = ctx({ bookKey: 'wangyangming-open2', bookLang: 'zh-CN', appLang: 'zh-CN' });

    // Fire 3 overlapping calls simultaneously (mimicking docLoadHandler + openBook + stabilizedHandler)
    await Promise.all([
      refreshSectionGlosses(doc, vs, c),
      refreshSectionGlosses(doc, vs, c),
      refreshSectionGlosses(doc, vs, c),
    ]);

    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);
    // Subsequent redundant stabilized call must keep all existing rubies untouched
    const beforeCount = doc.querySelectorAll('ruby.wl-gloss').length;
    await refreshSectionGlosses(doc, vs, c);
    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBe(beforeCount);
  });

  it('handles a 30,000-char Classical chapter quickly in a single pass with onGlossesChanged firing exactly once', async () => {
    const doc = document.implementation.createHTMLDocument('large-chapter');
    const para =
      '<p>人见其少时，漫不省究，躯壳起念，默坐澄心，着实用功，痛自省责。先生曰：知行合一，致良知者，圣学之要也。</p>';
    doc.body.innerHTML = para.repeat(500); // ~26,000 Chinese chars across 500 <p> tags
    const onGlossesChanged = vi.fn();
    const vs = viewSettings({ wordLensLevel: 3, wordLensHintLang: '' });
    const c = ctx({
      bookKey: 'wym-large-open1',
      sectionIndex: 5,
      bookLang: 'zh-CN',
      appLang: 'zh-CN',
      onGlossesChanged,
    });

    const t0 = performance.now();
    await Promise.all([
      refreshSectionGlosses(doc, vs, c),
      refreshSectionGlosses(doc, vs, c),
      refreshSectionGlosses(doc, vs, c),
    ]);
    const elapsed = performance.now() - t0;

    // Follow-up stabilized events must be 0ms no-ops
    await refreshSectionGlosses(doc, vs, c);
    await refreshSectionGlosses(doc, vs, c);

    expect(onGlossesChanged).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(1500);
    const rubies = doc.querySelectorAll('ruby.wl-gloss');
    expect(rubies.length).toBeGreaterThan(500);
    // Both first paragraph AND last paragraph must be annotated (no truncation)
    const paragraphs = doc.querySelectorAll('p');
    expect(paragraphs[0]?.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);
    expect(paragraphs[499]?.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);
  });

  it('does not loop or emit onGlossesChanged on 0-gloss cover/image sections', async () => {
    const doc = document.implementation.createHTMLDocument('cover-section');
    doc.body.innerHTML = '<div><img src="cover.jpg" alt="cover" /></div>';
    const onGlossesChanged = vi.fn();
    const vs = viewSettings({ wordLensLevel: 3, wordLensHintLang: '' });
    const c = ctx({
      bookKey: 'wym-cover-open1',
      sectionIndex: 0,
      bookLang: 'zh-CN',
      appLang: 'zh-CN',
      onGlossesChanged,
    });

    await refreshSectionGlosses(doc, vs, c);
    await refreshSectionGlosses(doc, vs, c);
    await refreshSectionGlosses(doc, vs, c);
    expect(onGlossesChanged).not.toHaveBeenCalled();
  });

  it('restores pinyin cleanly across book close/re-entry (new bookKey suffix) and Ch1 -> Ch2 -> Ch1 flips', async () => {
    const vs = viewSettings({ wordLensLevel: 3, wordLensHintLang: '' });

    // Open #1, Chapter 1
    const ch1DocA = document.implementation.createHTMLDocument('ch1-a');
    ch1DocA.body.innerHTML = '<p>人见其少时，漫不省究。</p>';
    await refreshSectionGlosses(
      ch1DocA,
      vs,
      ctx({ bookKey: 'wym-reentry-open1', sectionIndex: 1, bookLang: 'zh-CN', appLang: 'zh-CN' }),
    );
    expect(ch1DocA.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);

    // Flip to Chapter 2
    const ch2Doc = document.implementation.createHTMLDocument('ch2');
    ch2Doc.body.innerHTML = '<p>躯壳起念，默坐澄心。</p>';
    await refreshSectionGlosses(
      ch2Doc,
      vs,
      ctx({ bookKey: 'wym-reentry-open1', sectionIndex: 2, bookLang: 'zh-CN', appLang: 'zh-CN' }),
    );
    expect(ch2Doc.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);

    // Close & re-open book (new bookKey suffix!) -> fresh Document for Chapter 1
    const ch1DocB = document.implementation.createHTMLDocument('ch1-b');
    ch1DocB.body.innerHTML = '<p>人见其少时，漫不省究。</p>';
    await refreshSectionGlosses(
      ch1DocB,
      vs,
      ctx({ bookKey: 'wym-reentry-open2', sectionIndex: 1, bookLang: 'zh-CN', appLang: 'zh-CN' }),
    );
    expect(ch1DocB.querySelectorAll('ruby.wl-gloss').length).toBeGreaterThan(0);
  });

  it('preserves foliate-js #contentRange coverage to the very end of doc.body even when text nodes are direct children of body', async () => {
    const doc = document.implementation.createHTMLDocument('body-direct-text');
    doc.body.innerHTML = '第一段开篇。<br>第二段论述。<br>第三段结尾：人见其少时，漫不省究，终章完结。';
    // Simulate foliate-js paginator.js line 1101: `#contentRange.selectNodeContents(doc.body)`
    const contentRange = doc.createRange();
    contentRange.selectNodeContents(doc.body);
    const initialChildCount = doc.body.childNodes.length;

    await refreshSectionGlosses(
      doc,
      viewSettings({ wordLensLevel: 3, wordLensHintLang: '' }),
      ctx({ bookKey: 'wym-direct-open1', sectionIndex: 3, bookLang: 'zh-CN', appLang: 'zh-CN' }),
    );

    // 1-for-1 span.wl-wrap replacement keeps doc.body.childNodes.length identical so #contentRange never truncates!
    expect(doc.body.childNodes.length).toBe(initialChildCount);
    expect(contentRange.endOffset).toBe(initialChildCount);
    expect(contentRange.toString()).toContain('终章完结。');

    // Unwrapping must also keep #contentRange covering 100% of doc.body
    clearGlosses(doc, true);
    expect(contentRange.toString()).toContain('终章完结。');
  });

  it('patches 250 AI corrections across 6,000 rubies in < 150ms without DOM cloning or crashing', () => {
    const doc = document.implementation.createHTMLDocument('ai-patch-stress');
    const unit =
      '<p>请<ruby class="wl-gloss">大夫<rt>dà fū</rt></ruby>来看病，家住<ruby class="wl-gloss">六安<rt>liù ān</rt></ruby>，' +
      Array.from({ length: 18 }, (_, i) => `<ruby class="wl-gloss">词${i}<rt>cí</rt></ruby>`).join(
        '',
      ) +
      '</p>';
    doc.body.innerHTML = unit.repeat(300); // 6,000 <ruby> elements across 300 <p> tags

    const corrections = [
      { word: '大夫', context: '请大夫来看病', gloss: 'dài fu' },
      { word: '六安', context: '家住六安', gloss: 'lù ān' },
      ...Array.from({ length: 248 }, (_, i) => ({
        word: `未出现词${i}`,
        context: `上下文${i}`,
        gloss: 'wèi chū xiàn',
      })),
    ];

    const t0 = performance.now();
    const { patched, unmatched } = patchGlossesInPlace(doc, corrections);
    const elapsed = performance.now() - t0;

    expect(patched).toBe(2);
    expect(unmatched).toBe(248);
    expect(elapsed).toBeLessThan(150);
    expect(doc.querySelector('ruby.wl-gloss > rt')?.textContent).toBe('dài fu');
  });

  it('keeps Chinese detection intact on already-glossed EPUBs with wrong bookLang="en" metadata after AI proofreading refresh', async () => {
    const doc = document.implementation.createHTMLDocument('en-meta-zh-book');
    doc.body.innerHTML =
      '<p>人见其少时，漫不省究，躯壳起念，默坐澄心，着实用功，痛自省责。先生曰：知行合一，致良知者，圣学之要也。</p>';
    const vs = viewSettings({ wordLensLevel: 3, wordLensHintLang: '' });
    const c = ctx({
      bookKey: 'wym-en-meta-open1',
      sectionIndex: 1,
      bookLang: 'en', // Common broken EPUB metadata on Chinese books!
      appLang: 'zh-CN',
    });

    // 1. Initial render: detects Chinese and injects <ruby><rt>latin pinyin</rt></ruby>
    await refreshSectionGlosses(doc, vs, c);
    const initialCount = doc.querySelectorAll('ruby.wl-gloss').length;
    expect(initialCount).toBeGreaterThan(5);
    expect(mockedLoad).not.toHaveBeenCalled();

    // 2. Simulate AI proofreading finishing & re-running refreshSectionGlosses while <ruby><rt> are STILL in DOM:
    //    `isPredominantlyChinese` MUST ignore <rt> Latin pinyin so it doesn't flip to 'en' and wipe all rubies!
    invalidateSectionGlossCache(doc);
    await refreshSectionGlosses(doc, vs, c);
    expect(mockedLoad).not.toHaveBeenCalled();
    expect(doc.querySelectorAll('ruby.wl-gloss').length).toBe(initialCount);
  });
});
