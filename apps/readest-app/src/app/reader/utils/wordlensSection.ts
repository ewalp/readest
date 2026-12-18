import type { ConvertChineseVariant, ViewSettings } from '@/types/book';
import type { AppService } from '@/types/system';
import type { ProgressHandler } from '@/utils/transfer';
import { canTokenizeSource, getRankCutoff } from '@/services/wordlens/difficulty';
import { loadGlossIndex } from '@/services/wordlens/glossPacks';
import { planGlosses } from '@/services/wordlens/planner';
import type { GlossSource, VocabularyMarks } from '@/services/wordlens/types';
import {
  buildSectionTextModel,
  applyGlosses,
  applyGlossesAsync,
  clearGlosses,
} from '@/app/reader/utils/wordlensRuby';
import { cutZh, isJiebaReady } from '@/utils/jieba';
import { initSimpleCC, runSimpleCC } from '@/utils/simplecc';

/** Normalize a book language tag to its 2-letter base source code, or fallback to 'zh' if Chinese text/metadata is present. */
export const toWordLensSource = (lang?: string | null): string | null => {
  if (!lang) return 'zh'; // Fallback to 'zh' for books with empty/missing language metadata
  const l = lang.toLowerCase().trim();
  // Support BCP 47 and ISO 639-1/2/3 codes for Chinese (zh, zh-CN, zh-TW, zh-HK, zh-Hans, zh-Hant, cmn, yue, chi, zho)
  if (
    l.startsWith('zh') ||
    l.startsWith('cmn') ||
    l.startsWith('yue') ||
    l.startsWith('chi') ||
    l.startsWith('zho') ||
    l.includes('chinese') ||
    l.includes('mandarin')
  ) {
    return 'zh';
  }
  const base = l.split(/[-_,; ]/)[0] || '';
  return base || 'zh';
};

/**
 * The en-zh pack stores Simplified glosses (ECDICT), and a Traditional hint
 * (zh-TW / zh-HK / zh-MO / zh-Hant) resolves to that same pack by base code.
 * Rather than ship a second pack per script, convert the glosses at render time
 * with the bundled OpenCC tables: Taiwan gets its phrase table (软件 → 軟體),
 * Hong Kong / Macau the HK table, plain zh-Hant the character-only conversion.
 */
export const glossChineseVariant = (hintTag: string): ConvertChineseVariant | null => {
  const subtags = hintTag.toLowerCase().split('-');
  if (subtags[0] !== 'zh') return null;
  const region = subtags[subtags.length - 1]; // zh-TW and zh-Hant-TW both end in tw
  if (region === 'tw') return 's2twp';
  if (region === 'hk' || region === 'mo') return 's2hk';
  return subtags.includes('hant') ? 's2t' : null;
};

interface RefreshContext {
  appService: AppService;
  bookKey?: string;
  sectionIndex?: number | string;
  bookLang?: string | null;
  /** App UI locale (full tag, e.g. zh-TW), used as the hint when none is selected. */
  appLang: string;
  /**
   * Whether the reader may silently download an uncached pack. Threaded to
   * loadGlossIndex → ensurePack; when false an uncached pack yields no glosses
   * (the user downloads it explicitly from the Word Lens sub-page).
   */
  allowDownload?: boolean;
  onProgress?: ProgressHandler;
  /** The reader's Learning / Mastered words for the book's language. */
  vocabulary?: VocabularyMarks;
  /**
   * Called after hints are drawn or removed. They reflow the text under the
   * highlights drawn on the page without resizing the section, so nothing else
   * tells the reader to redraw them.
   */
  onGlossesChanged?: () => void;
}

const NO_PACK: GlossSource = { lookup: () => null };

// Per-document generation counter. Dragging the difficulty slider fires the
// settings effect repeatedly, producing overlapping refresh calls. A later call
// supersedes earlier ones: each call stamps its generation, and any call whose
// stamp is stale after the `await` bails before touching the DOM, so the latest
const refreshGen = new WeakMap<Document, number>();
const appliedLevelMap = new WeakMap<Document, number>();

export const invalidateSectionGlossCache = (doc?: Document): void => {
  if (doc) appliedLevelMap.delete(doc);
};

/** Detect whether a document's text is predominantly Chinese (handles EPUBs with missing/wrong dc:language metadata like 'en' or 'und'). */
const isPredominantlyChinese = (doc: Document): boolean => {
  const sample = (doc.body ?? doc.documentElement)?.textContent?.replace(/\s+/g, '').slice(0, 500) ?? '';
  if (sample.length < 10) return false;
  const hanMatches = sample.match(/[\u4e00-\u9fff]/g);
  return !!hanMatches && hanMatches.length >= 10 && hanMatches.length / sample.length >= 0.3;
};

/** Re-render glosses for one section doc. Clears first, then injects if enabled. */
export const refreshSectionGlosses = async (
  doc: Document,
  viewSettings: ViewSettings,
  ctx: RefreshContext,
): Promise<void> => {
  try {
    const rawSource = toWordLensSource(ctx.bookLang);
    const source =
      rawSource === 'zh' || (ctx.bookLang !== 'en' && !rawSource)
        ? 'zh'
        : isPredominantlyChinese(doc)
          ? 'zh'
          : rawSource;

    // If this document already has glosses applied for the exact same level (zh fast path), DO NOT re-render / clear on scroll!
    if (
      viewSettings.wordLensEnabled &&
      ctx.bookKey &&
      source === 'zh' &&
      appliedLevelMap.get(doc) === viewSettings.wordLensLevel &&
      doc.querySelectorAll('.wl-gloss').length > 0
    ) {
      return;
    }

    const myGen = (refreshGen.get(doc) ?? 0) + 1;
    refreshGen.set(doc, myGen);
    // Clearing unwraps the <ruby> under a live selection; redo the whole
    // refresh once it clears. The bump above drops any older pending draw.
    if (hasLiveSelection(doc)) {
      whenSelectionClears(doc, () => void refreshSectionGlosses(doc, viewSettings, ctx));
      return;
    }
    // With Word Lens on, join the text even without hints to clear: a word
    // split across adjacent text nodes (a translation's unwrapped tags leave
    // them) can't be hinted.
    if (clearGlosses(doc, viewSettings.wordLensEnabled)) ctx.onGlossesChanged?.();
    if (!viewSettings.wordLensEnabled) {
      appliedLevelMap.delete(doc);
      return;
    }
    if (!source || !canTokenizeSource(source)) return;
    const hintTag = viewSettings.wordLensHintLang || ctx.appLang;
    const hint = hintTag.toLowerCase().split('-')[0] || '';
    // Same-language packs (e.g. en-en monolingual) are allowed; availability is
    // decided by the manifest — loadGlossIndex returns null when no pack exists.
    if (!hint) return;

    const level = viewSettings.wordLensLevel ?? 3;
    const bookHash = ctx.bookKey?.split('-')[0] || ctx.bookKey;
    const sectionIndex =
      ctx.sectionIndex !== undefined
        ? String(ctx.sectionIndex)
        : (doc.defaultView?.frameElement as Element | undefined)?.getAttribute?.('data-index') ||
          doc.location?.pathname ||
          doc.location?.href ||
          '0';

    // 1. FAST PATH: If already cached in IndexedDB (keyed by stable bookHash!), apply without recomputing!
    if (bookHash) {
      try {
        const { wordLensDB } = await import('@/services/wordlens/wordlensDB');
        const cached = await wordLensDB.getSectionGlosses(bookHash, sectionIndex, level);
        if (cached && cached.length) {
          if (refreshGen.get(doc) === myGen) {
            clearGlosses(doc);
            const model = buildSectionTextModel(doc);
            const finished = await applyGlossesAsync(
              doc,
              model,
              cached,
              () => refreshGen.get(doc) === myGen,
            );
            if (finished) {
              appliedLevelMap.set(doc, level);
              ctx.onGlossesChanged?.();
            }
          }
          return;
        }
      } catch {
        // Fallback to initial calculation if DB read fails
      }
    }

    // 2. COMPUTE PATH: For zh -> zh (built-in Classical & Modern pinyin engine), NEVER wait on overseas CDN manifest!
    let index: GlossSource | null = null;
    if (source === 'zh' && hint === 'zh') {
      const { DynamicZhPinyinSource } = await import('@/services/wordlens/zhPinyinSource');
      index = new DynamicZhPinyinSource(undefined, bookHash);
    } else {
      index = await loadGlossIndex(ctx.appService, source, hint, {
        onProgress: ctx.onProgress,
        allowDownload: ctx.allowDownload,
      });
      if (refreshGen.get(doc) !== myGen) return; // a newer refresh superseded us
      if (!index && source === 'zh') {
        const { DynamicZhPinyinSource } = await import('@/services/wordlens/zhPinyinSource');
        index = new DynamicZhPinyinSource(undefined, bookHash);
      }
    }
    if (refreshGen.get(doc) !== myGen) return;
    // Without a pack, only Learning words with a saved hint can be drawn.
    if (!index && !ctx.vocabulary?.learning.size) return;
    if (source === 'zh' && !isJiebaReady()) {
      try {
        const { initJieba } = await import('@/utils/jieba');
        await initJieba();
      } catch {
        // Continue if jieba initialization fails
      }
      if (refreshGen.get(doc) !== myGen) return;
    }
    const zhVariant = glossChineseVariant(hintTag);
    if (zhVariant) {
      await initSimpleCC();
      if (refreshGen.get(doc) !== myGen) return;
    }
    const apply = async () => {
      if (refreshGen.get(doc) !== myGen) return;
      const model = buildSectionTextModel(doc);
      const occ = planGlosses(model.text, index ?? NO_PACK, {
        sourceLang: source,
        rankCutoff: getRankCutoff(source, viewSettings.wordLensLevel),
        cutZh: source === 'zh' && isJiebaReady() ? cutZh : undefined,
        monolingual: hint === source, // en-en: gloss is a build-formatted definition
        vocabulary: ctx.vocabulary,
        canRender: model.canRender,
      });
      if (zhVariant) for (const o of occ) o.gloss = runSimpleCC(o.gloss, zhVariant);
      if (occ.length) {
        if (occ.length <= 350) {
          applyGlosses(doc, model, occ);
          appliedLevelMap.set(doc, level);
          ctx.onGlossesChanged?.();
        } else {
          const finished = await applyGlossesAsync(
            doc,
            model,
            occ,
            () => refreshGen.get(doc) === myGen,
          );
          if (!finished) return;
          appliedLevelMap.set(doc, level);
          ctx.onGlossesChanged?.();
        }
        if (bookHash && source === 'zh') {
          import('@/services/wordlens/wordlensDB')
            .then(({ wordLensDB }) => {
              wordLensDB.saveSectionGlosses(bookHash, sectionIndex, level, occ).catch(() => {});
            })
            .catch(() => {});
        }
      }
    };
    // The reader may have selected text while the pack loaded.
    if (!hasLiveSelection(doc)) {
      pendingUntilClear.delete(doc);
      await apply();
    } else {
      whenSelectionClears(doc, () => {
        void apply().catch((err) => {
          console.warn('[wordlens] refresh failed', err);
        });
      });
    }
  } catch (err) {
    console.warn('[wordlens] refresh failed', err);
  }
};

// Latest deferred refresh per document; a newer one replaces it.
const pendingUntilClear = new WeakMap<Document, () => void>();

/**
 * Run `fn` now, or once the document's selection collapses. Re-rendering hints
 * unwraps the <ruby> around a hinted word, so doing it under a live selection
 * (marking a word in the dictionary popup) would collapse the selection and
 * close the popup the reader is using.
 */
const hasLiveSelection = (doc: Document) => {
  const sel = doc.getSelection();
  return !!sel && !sel.isCollapsed && sel.rangeCount > 0;
};

export const whenSelectionClears = (doc: Document, fn: () => void): void => {
  if (!hasLiveSelection(doc)) {
    pendingUntilClear.delete(doc);
    fn();
    return;
  }
  const waiting = pendingUntilClear.has(doc);
  pendingUntilClear.set(doc, fn);
  if (waiting) return;
  const onChange = () => {
    if (hasLiveSelection(doc)) return;
    doc.removeEventListener('selectionchange', onChange);
    const run = pendingUntilClear.get(doc);
    pendingUntilClear.delete(doc);
    run?.();
  };
  doc.addEventListener('selectionchange', onChange);
};
