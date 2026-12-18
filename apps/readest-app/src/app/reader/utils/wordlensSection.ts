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
  clearGlosses,
  extractCleanSectionText,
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
// stamp is stale after the `await` bails before touching the DOM.
const refreshGen = new WeakMap<Document, number>();
const appliedSigMap = new WeakMap<Document, string>();
const inFlightSigMap = new WeakMap<Document, string>();

export const invalidateSectionGlossCache = (doc?: Document): void => {
  if (!doc) return;
  appliedSigMap.delete(doc);
  inFlightSigMap.delete(doc);
};

/**
 * Detect whether a document's text is predominantly Chinese (handles EPUBs with missing/wrong
 * dc:language metadata like 'en' or 'und'). Uses `extractCleanSectionText` to exclude `<rt>`
 * pinyin annotations — otherwise an already-glossed Chinese document (1 Hanzi + 4-6 Latin
 * pinyin chars inside `<rt>`) would drop below the 30% Hanzi ratio and falsely flip to `'en'`!
 */
const isPredominantlyChinese = (doc: Document): boolean => {
  const sample = extractCleanSectionText(doc, 1200).replace(/\s+/g, '').slice(0, 500);
  if (sample.length < 10) return false;
  const hanMatches = sample.match(/[\u4e00-\u9fff]/g);
  return !!hanMatches && hanMatches.length >= 10 && hanMatches.length / sample.length >= 0.3;
};

/** Re-render glosses for one section doc. */
export const refreshSectionGlosses = async (
  doc: Document,
  viewSettings: ViewSettings,
  ctx: RefreshContext,
): Promise<void> => {
  const level = viewSettings.wordLensLevel ?? 3;
  const hintTag = viewSettings.wordLensHintLang || ctx.appLang;
  const vocabSig = ctx.vocabulary
    ? `${ctx.vocabulary.learning.size}:${ctx.vocabulary.mastered.size}`
    : '';
  let mySig: string | null = null;
  try {
    const rawSource = toWordLensSource(ctx.bookLang);
    const source =
      rawSource === 'zh' || (ctx.bookLang !== 'en' && !rawSource)
        ? 'zh'
        : isPredominantlyChinese(doc)
          ? 'zh'
          : rawSource;

    const sig = `${!!viewSettings.wordLensEnabled}|${level}|${hintTag}|${source ?? ''}|${vocabSig}`;

    // 1. Dedupe: if this document ALREADY has glosses applied for the exact same settings,
    //    or an identical refresh is already in flight, bail immediately WITHOUT clearing or cancelling!
    if (viewSettings.wordLensEnabled && source === 'zh') {
      if (appliedSigMap.get(doc) === sig) {
        return;
      }
      if (inFlightSigMap.get(doc) === sig) {
        return;
      }
    }

    const myGen = (refreshGen.get(doc) ?? 0) + 1;
    refreshGen.set(doc, myGen);

    // Clearing unwraps the <ruby> under a live selection; redo the whole
    // refresh once it clears. The bump above drops any older pending draw.
    if (hasLiveSelection(doc)) {
      whenSelectionClears(doc, () => void refreshSectionGlosses(doc, viewSettings, ctx));
      return;
    }

    if (!viewSettings.wordLensEnabled) {
      appliedSigMap.delete(doc);
      inFlightSigMap.delete(doc);
      if (clearGlosses(doc, false)) ctx.onGlossesChanged?.();
      return;
    }

    if (!source || !canTokenizeSource(source)) {
      if (clearGlosses(doc, true)) ctx.onGlossesChanged?.();
      return;
    }
    const hint = hintTag.toLowerCase().split('-')[0] || '';
    // Same-language packs (e.g. en-en monolingual) are allowed; availability is
    // decided by the manifest — loadGlossIndex returns null when no pack exists.
    if (!hint) {
      if (clearGlosses(doc, true)) ctx.onGlossesChanged?.();
      return;
    }

    mySig = sig;
    inFlightSigMap.set(doc, sig);

    const bookHash = ctx.bookKey?.split('-')[0] || ctx.bookKey;
    const sectionIndex =
      ctx.sectionIndex !== undefined
        ? String(ctx.sectionIndex)
        : (doc.defaultView?.frameElement as Element | undefined)?.getAttribute?.('data-index') ||
          doc.location?.pathname ||
          doc.location?.href ||
          '0';

    // 2. FAST PATH: If already cached in IndexedDB (keyed by stable bookHash!), apply synchronously in one pass!
    if (bookHash && source === 'zh' && hint === 'zh') {
      try {
        const { wordLensDB } = await import('@/services/wordlens/wordlensDB');
        const cached = await wordLensDB.getSectionGlosses(bookHash, sectionIndex, level);
        if (refreshGen.get(doc) !== myGen) return;
        if (cached && cached.length) {
          const applyCached = () => {
            if (refreshGen.get(doc) !== myGen) return false;
            clearGlosses(doc, true);
            const model = buildSectionTextModel(doc);
            const sample = cached[0]!;
            if (model.text.slice(sample.start, sample.end) !== sample.word) {
              return false;
            }
            applyGlosses(doc, model, cached);
            appliedSigMap.set(doc, sig);
            ctx.onGlossesChanged?.();
            return true;
          };
          if (!hasLiveSelection(doc)) {
            if (applyCached()) return;
          } else {
            whenSelectionClears(doc, () => {
              applyCached();
            });
            return;
          }
        }
      } catch {
        // Fallback to compute path if DB read fails
      }
    }

    // 3. COMPUTE PATH: For zh -> zh (built-in Classical & Modern pinyin engine), NEVER wait on overseas CDN manifest!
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
    if (!index && !ctx.vocabulary?.learning.size) {
      if (clearGlosses(doc, true)) ctx.onGlossesChanged?.();
      return;
    }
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

    const apply = () => {
      if (refreshGen.get(doc) !== myGen) return;
      // Atomic unwrap + join + re-inject in ONE synchronous tick (zero blank flash!)
      const removed = clearGlosses(doc, true);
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
        applyGlosses(doc, model, occ);
        appliedSigMap.set(doc, sig);
        ctx.onGlossesChanged?.();
        if (bookHash && source === 'zh') {
          import('@/services/wordlens/wordlensDB')
            .then(({ wordLensDB }) => {
              wordLensDB.saveSectionGlosses(bookHash, sectionIndex, level, occ).catch(() => {});
            })
            .catch(() => {});
        }
      } else {
        appliedSigMap.set(doc, sig);
        if (removed) ctx.onGlossesChanged?.();
      }
    };

    // The reader may have selected text while the pack loaded.
    whenSelectionClears(doc, apply);
  } catch (err) {
    console.warn('[wordlens] refresh failed', err);
  } finally {
    if (mySig && inFlightSigMap.get(doc) === mySig) {
      inFlightSigMap.delete(doc);
    }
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
