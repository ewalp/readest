import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { saveViewSettings } from '@/helpers/settings';
import { getLocale, isCJKEnv } from '@/utils/misc';
import { formatBytes } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { TRANSLATED_LANGS } from '@/services/constants';
import {
  WORD_LENS_MIN_LEVEL,
  WORD_LENS_MAX_LEVEL,
  cefrLabel,
} from '@/services/wordlens/difficulty';
import { toWordLensSource } from '@/app/reader/utils/wordlensSection';
import {
  deletePack,
  ensurePack,
  fetchManifest,
  getPackStatus,
  listAvailableTargets,
  type WordLensManifest,
  type WordLensPack,
} from '@/services/wordlens/glossPacks';
import SubPageHeader from './SubPageHeader';
import ColorInput from './theme/ColorInput';
import { BoxedList, SettingsRow, SettingsSelect, SettingsSwitchRow } from './primitives';

// Swatch shown for the "default" (muted, theme-adaptive) gloss color, which has
// no fixed hex of its own. Picking any color overrides; "Default" clears back.
const DEFAULT_GLOSS_SWATCH = '#808080';

interface WordLensPanelProps {
  bookKey: string;
  onBack: () => void;
}

const baseCode = (lang?: string | null): string => (lang || '').toLowerCase().split('-')[0] || '';

const WordLensPanel: React.FC<WordLensPanelProps> = ({ bookKey, onBack }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { getViewSettings, setViewSettings } = useReaderStore();
  const { getBookData } = useBookDataStore();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const bookData = getBookData(bookKey);

  const appLang = baseCode(getLocale());
  const bookSource = toWordLensSource(bookData?.book?.primaryLanguage);

  const [wordLensEnabled, setWordLensEnabled] = useState(viewSettings.wordLensEnabled ?? false);
  const [wordLensLevel, setWordLensLevel] = useState(viewSettings.wordLensLevel ?? 3);
  const [hintLang, setHintLang] = useState(viewSettings.wordLensHintLang || appLang);
  const [glossFontSize, setGlossFontSize] = useState(viewSettings.wordLensGlossFontSize ?? 0.5);
  const [glossColor, setGlossColor] = useState(viewSettings.wordLensGlossColor ?? '');
  // Track the latest gloss color so ColorInput's onCommit (no args) persists the
  // value the user landed on after dragging, without re-injecting CSS per tick.
  const glossColorRef = useRef(glossColor);
  glossColorRef.current = glossColor;
  const [autoDownload, setAutoDownload] = useState(
    settings.globalReadSettings.wordLensAutoDownload ?? true,
  );

  const [manifest, setManifest] = useState<WordLensManifest | null>(null);
  const [packStatus, setPackStatus] = useState<{ pack: WordLensPack; downloaded: boolean } | null>(
    null,
  );
  const [resolving, setResolving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [aiProofreading, setAiProofreading] = useState(false);
  const [aiProgress, setAiProgress] = useState<string>('');
  const [aiLastCorrections, setAiLastCorrections] = useState<
    Array<{ word: string; context?: string; gloss: string }>
  >([]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Fetch the manifest once on mount to filter the hint-language selector and
  // resolve the data-pack row. If it fails, the selector falls back to the full
  // TRANSLATED_LANGS list (see availableTargets below).
  useEffect(() => {
    if (!appService) return;
    let cancelled = false;
    void fetchManifest(appService).then((m) => {
      if (!cancelled) setManifest(m);
    });
    return () => {
      cancelled = true;
    };
  }, [appService]);

  useEffect(() => {
    if (wordLensEnabled === viewSettings.wordLensEnabled) return;
    saveViewSettings(envConfig, bookKey, 'wordLensEnabled', wordLensEnabled, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordLensEnabled]);

  useEffect(() => {
    if (wordLensLevel === viewSettings.wordLensLevel) return;
    saveViewSettings(envConfig, bookKey, 'wordLensLevel', wordLensLevel, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordLensLevel]);

  // Re-resolve the data-pack row whenever the (source → hint) pair changes.
  useEffect(() => {
    if (!appService || !bookSource) {
      setPackStatus(null);
      return;
    }
    const hint = baseCode(hintLang) || appLang;
    // Same-language pairs (e.g. en-en) are allowed; getPackStatus returns null
    // when the manifest has no pack for the pair, which renders the empty row.
    if (!hint) {
      setPackStatus(null);
      return;
    }
    let cancelled = false;
    setResolving(true);
    void getPackStatus(appService, bookSource, hint)
      .then((status) => {
        if (!cancelled) setPackStatus(status);
      })
      .finally(() => {
        if (!cancelled) setResolving(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService, bookSource, hintLang, appLang, manifest]);

  // The manifest's `target` codes are 2-letter base codes (en, zh, fr…), while
  // TRANSLATED_LANGS keys can be regional (zh-CN, pt-BR). Match by base code so
  // e.g. an en→zh pack surfaces the "简体中文"/"正體中文" options.
  const availableTargets = manifest && bookSource ? listAvailableTargets(manifest, bookSource) : [];

  const getHintLangOptions = () => {
    const entries = Object.entries(TRANSLATED_LANGS).map(([value, label]) => ({ value, label }));
    // When the manifest is available, restrict to targets it offers (or zh for Chinese books)
    const targetsWithZh =
      bookSource === 'zh' ? [...new Set([...availableTargets, 'zh'])] : availableTargets;
    const filtered =
      targetsWithZh.length > 0
        ? entries.filter((o) => targetsWithZh.includes(baseCode(o.value)))
        : entries;
    filtered.sort((a, b) => a.label.localeCompare(b.label));
    return [{ value: '', label: _('Auto') }, ...filtered];
  };

  const hintLangOptions = getHintLangOptions();

  // Map the stored hint (possibly '' = auto, or a base code like 'zh') to the
  // option that should appear selected. '' shows Auto; a base code resolves to
  // the first option whose base code matches (e.g. 'zh' → 'zh-CN').
  const selectedHintValue = (() => {
    const stored = viewSettings.wordLensHintLang;
    if (!stored) return '';
    if (hintLangOptions.some((o) => o.value === stored)) return stored;
    const byBase = hintLangOptions.find((o) => baseCode(o.value) === baseCode(stored));
    return byBase?.value ?? '';
  })();

  const handleSelectHintLang = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const option = event.target.value;
    setHintLang(option || appLang);
    saveViewSettings(envConfig, bookKey, 'wordLensHintLang', option, false, false);
    viewSettings.wordLensHintLang = option;
    setViewSettings(bookKey, { ...viewSettings });
  };

  // Gloss appearance (font size + color) drives the <rt> CSS via getRubyStyles, so
  // saving with applyStyles (default) re-injects the stylesheet and restyles the
  // already-rendered glosses live — no DOM rebuild / re-gloss needed.
  const glossFontSizeOptions = [
    { value: '0.4', label: _('Small') },
    { value: '0.5', label: _('Default') },
    { value: '0.65', label: _('Large') },
    { value: '0.8', label: _('Extra Large') },
  ];

  const handleSelectGlossFontSize = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const value = Number(event.target.value) || 0.5;
    setGlossFontSize(value);
    saveViewSettings(envConfig, bookKey, 'wordLensGlossFontSize', value);
  };

  const handleGlossColorChange = (hex: string) => setGlossColor(hex);

  const handleGlossColorCommit = () => {
    saveViewSettings(envConfig, bookKey, 'wordLensGlossColor', glossColorRef.current);
  };

  const handleResetGlossColor = () => {
    setGlossColor('');
    saveViewSettings(envConfig, bookKey, 'wordLensGlossColor', '');
  };

  const handleToggleAutoDownload = () => {
    const next = !autoDownload;
    setAutoDownload(next);
    settings.globalReadSettings.wordLensAutoDownload = next;
    setSettings(settings);
    saveSettings(envConfig, settings);
  };

  const handleDownload = async () => {
    if (!appService || !packStatus || downloading) return;
    setDownloading(true);
    setProgress(0);
    try {
      const path = await ensurePack(appService, packStatus.pack, {
        allowDownload: true,
        onProgress: ({ progress: done, total }) => {
          if (total > 0) setProgress(Math.floor((done / total) * 100));
        },
      });
      if (path) {
        setPackStatus({ ...packStatus, downloaded: true });
        eventDispatcher.dispatch('toast', {
          type: 'success',
          message: _('Word Lens data downloaded'),
        });
      } else {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to download Word Lens data'),
        });
      }
    } catch {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to download Word Lens data'),
      });
    } finally {
      setDownloading(false);
      setProgress(null);
    }
  };

  const handleDelete = async () => {
    if (!appService || !packStatus) return;
    await deletePack(appService, packStatus.pack);
    setPackStatus({ ...packStatus, downloaded: false });
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Word Lens data removed') });
  };

  const renderDataPackRow = () => {
    if (!bookSource) {
      return (
        <SettingsRow
          label={_('Data pack')}
          description={_('Open a book to manage its data pack.')}
        />
      );
    }
    if (resolving) {
      return (
        <SettingsRow label={_('Data pack')}>
          <span className='loading loading-spinner loading-sm' />
        </SettingsRow>
      );
    }
    if (!packStatus) {
      return (
        <SettingsRow
          label={_('Data pack')}
          description={
            bookSource === 'zh'
              ? _('Built-in dynamic pinyin & Chinese gloss engine active.')
              : _('No data available for this language pair yet.')
          }
        />
      );
    }
    const size = formatBytes(packStatus.pack.bytes);
    if (packStatus.downloaded) {
      return (
        <SettingsRow label={_('Data pack')} description={`${_('Downloaded')} · ${size}`}>
          <button
            type='button'
            onClick={handleDelete}
            className='btn btn-ghost btn-sm eink-bordered shrink-0'
          >
            {_('Delete')}
          </button>
        </SettingsRow>
      );
    }
    return (
      <SettingsRow label={_('Data pack')} description={size}>
        <div className='flex items-center gap-2'>
          {downloading && progress !== null && progress > 0 && (
            <div
              className='radial-progress flex items-center justify-center'
              style={
                {
                  '--value': progress,
                  '--size': '2.25rem',
                  fontSize: '0.6rem',
                  lineHeight: '0.8rem',
                } as React.CSSProperties
              }
              aria-valuenow={progress}
              role='progressbar'
            >
              {progress}%
            </div>
          )}
          <button
            type='button'
            onClick={handleDownload}
            disabled={downloading}
            className='btn btn-contrast btn-sm shrink-0'
          >
            {_('Download')}
          </button>
        </div>
      </SettingsRow>
    );
  };

  return (
    <div className={clsx('my-4 w-full space-y-6')}>
      <SubPageHeader
        parentLabel={_('Language')}
        currentLabel={_('Word Lens')}
        description={_(
          'Show a short native-language hint above difficult words. Words above your level get a hint.',
        )}
        onBack={onBack}
      />

      <BoxedList title={_('Word Lens')} data-setting-id='settings.wordlens.main'>
        <SettingsSwitchRow
          label={_('Enable Word Lens')}
          checked={wordLensEnabled}
          onChange={() => setWordLensEnabled(!wordLensEnabled)}
          data-setting-id='settings.wordlens.enabled'
        />
        <SettingsRow label={_('Level')} description={_('CEFR level')} disabled={!wordLensEnabled}>
          <div className='flex items-center gap-2'>
            <input
              type='range'
              className='range range-sm eink-bordered'
              min={WORD_LENS_MIN_LEVEL}
              max={WORD_LENS_MAX_LEVEL}
              step={1}
              value={wordLensLevel}
              disabled={!wordLensEnabled}
              aria-label={_('Vocabulary level')}
              onChange={(e) => setWordLensLevel(Number(e.target.value))}
              data-setting-id='settings.wordlens.level'
            />
            <span className='text-base-content/70 w-6 text-end text-sm tabular-nums'>
              {cefrLabel(wordLensLevel)}
            </span>
          </div>
        </SettingsRow>
        <SettingsRow label={_('Language')}>
          <SettingsSelect
            value={selectedHintValue}
            onChange={handleSelectHintLang}
            ariaLabel={_('Language')}
            options={hintLangOptions}
          />
        </SettingsRow>
        <SettingsRow
          label={_('Hint size')}
          description={_('Gloss text size above the word')}
          disabled={!wordLensEnabled}
        >
          <SettingsSelect
            value={String(glossFontSize)}
            onChange={handleSelectGlossFontSize}
            ariaLabel={_('Hint size')}
            options={glossFontSizeOptions}
            disabled={!wordLensEnabled}
          />
        </SettingsRow>
        <SettingsRow
          label={_('Hint color')}
          description={glossColor ? glossColor : _('Default')}
          disabled={!wordLensEnabled}
        >
          <div className='flex items-center gap-2'>
            {glossColor && (
              <button
                type='button'
                onClick={handleResetGlossColor}
                className='btn btn-ghost btn-xs eink-bordered shrink-0'
              >
                {_('Default')}
              </button>
            )}
            <ColorInput
              label={_('Hint color')}
              value={glossColor || DEFAULT_GLOSS_SWATCH}
              onChange={handleGlossColorChange}
              onCommit={handleGlossColorCommit}
              showPickerIcon
              pickerPosition='right'
            />
          </div>
        </SettingsRow>
      </BoxedList>

      <BoxedList title={_('Data')}>
        {renderDataPackRow()}
        {(bookSource === 'zh' || !bookSource || isCJKEnv()) && (
          <>
            <SettingsRow
              label={_('AI 增量校对')}
              description={_(
                '后台校对当前章的人名、地名、现代语境多音字与文言异读；不清空现有注音，原地无感替换',
              )}
              disabled={!wordLensEnabled}
            >
              <button
                type='button'
                disabled={!wordLensEnabled || aiProofreading}
                onClick={async () => {
                  const aiSettings = useSettingsStore.getState().settings?.aiSettings;
                  if (!aiSettings?.enabled) {
                    eventDispatcher.dispatch('toast', {
                      type: 'warning',
                      message: _('请先在设置中启用并配置 AI 服务'),
                    });
                    return;
                  }

                  setAiProofreading(true);
                  setAiProgress('');
                  setAiLastCorrections([]);
                  eventDispatcher.dispatch('toast', {
                    type: 'info',
                    message: _('AI 正在后台增量校对当前章，原有注音保持不变...'),
                  });

                  try {
                    const { getAIProvider } = await import('@/services/ai/providers');
                    const { correctSectionWithAI, DynamicZhPinyinSource } = await import(
                      '@/services/wordlens/zhPinyinSource'
                    );
                    const { extractCleanSectionText, patchGlossesInPlace } = await import(
                      '@/app/reader/utils/wordlensRuby'
                    );
                    const { refreshSectionGlosses, invalidateSectionGlossCache } = await import(
                      '@/app/reader/utils/wordlensSection'
                    );
                    const { wordLensDB } = await import('@/services/wordlens/wordlensDB');

                    const source = new DynamicZhPinyinSource(undefined, bookKey);
                    const foliateView = useReaderStore.getState().getView(bookKey);
                    const allContents = foliateView?.renderer?.getContents?.() || [];
                    const currentSection =
                      useReaderStore.getState().getProgress(bookKey)?.section?.current;
                    const matchedContents =
                      currentSection !== undefined
                        ? allContents.filter((c) => c.index === currentSection)
                        : [];
                    const targetContents =
                      matchedContents.length > 0
                        ? matchedContents
                        : allContents.length > 0
                          ? [allContents[0]!]
                          : [];
                    const level = (getViewSettings(bookKey) || viewSettings).wordLensLevel ?? 3;
                    let totalCorrected = 0;
                    const collectedCorrections: Array<{
                      word: string;
                      context?: string;
                      gloss: string;
                    }> = [];

                    for (const { doc, index } of targetContents) {
                      if (!doc || !doc.isConnected) continue;
                      // Non-destructive: read plain text directly WITHOUT clearing existing <ruby> tags!
                      const plainText = extractCleanSectionText(doc);
                      if (!plainText.trim()) continue;

                      let sectionPatches: Array<{ word: string; context?: string; gloss: string }> =
                        [];
                      const corrected = await correctSectionWithAI(
                        plainText,
                        source,
                        () => getAIProvider(aiSettings),
                        {
                          bookKey,
                          onChunkProgress: (cur, total) => {
                            if (mountedRef.current) setAiProgress(`${cur}/${total}`);
                          },
                          onCorrections: (items) => {
                            sectionPatches = items;
                          },
                        },
                      );

                      // Re-check document connectivity after async AI call (user may have turned page or closed book)
                      if (corrected > 0 && doc.isConnected) {
                        totalCorrected += corrected;
                        collectedCorrections.push(...sectionPatches);
                        const sectionKey =
                          index !== undefined
                            ? String(index)
                            : (doc.defaultView?.frameElement as Element | undefined)?.getAttribute?.(
                                'data-index',
                              ) ||
                              doc.location?.pathname ||
                              doc.location?.href ||
                              '0';

                        // Invalidate ONLY this section's DB cache so re-opening keeps AI corrections
                        await wordLensDB.deleteSectionGlosses(bookKey, sectionKey, level);

                        // Hot-swap matching <rt> tags in place (O(R+C), zero DOM cloning!)
                        const { unmatched } = patchGlossesInPlace(doc, sectionPatches);
                        const liveVs = getViewSettings(bookKey) || viewSettings;
                        // Only re-plan locally (0ms, no network) if AI spotted words not yet wrapped
                        if (unmatched > 0 && appService) {
                          invalidateSectionGlossCache(doc);
                          await refreshSectionGlosses(doc, liveVs, {
                            appService,
                            bookKey,
                            sectionIndex: index,
                            bookLang: bookData?.book?.primaryLanguage,
                            appLang,
                            onGlossesChanged: () => {
                              eventDispatcher.dispatch('wordlens-glosses-changed', { bookKey });
                            },
                          });
                        } else {
                          eventDispatcher.dispatch('wordlens-glosses-changed', { bookKey });
                        }
                        // Safely expand paginated columns if needed without jumping scroll
                        if (!liveVs.scrolled) {
                          const { getStyles } = await import('@/utils/style');
                          const { useCustomFontStore } = await import('@/store/customFontStore');
                          requestAnimationFrame(() => {
                            try {
                              foliateView?.renderer?.setStyles?.(
                                getStyles(
                                  liveVs,
                                  undefined,
                                  useCustomFontStore.getState().getLoadedFonts(),
                                ),
                              );
                            } catch {}
                          });
                        }
                      }
                    }

                    if (mountedRef.current && collectedCorrections.length > 0) {
                      setAiLastCorrections(collectedCorrections);
                    }

                    eventDispatcher.dispatch('toast', {
                      type: 'success',
                      message:
                        totalCorrected > 0
                          ? `${_('AI 增量校对完成，已原地更新并持久化！')}（共校准 ${totalCorrected} 处）`
                          : _('AI 审校完成：当前章节注音均准确无误！'),
                    });
                  } catch (e) {
                    console.error('[wordlens] AI incremental proofreading failed:', e);
                    eventDispatcher.dispatch('toast', {
                      type: 'error',
                      message: _('AI 校对失败（原有注音已保留），请检查网络或模型配置'),
                    });
                  } finally {
                    if (mountedRef.current) {
                      setAiProofreading(false);
                      setAiProgress('');
                    }
                  }
                }}
                className='btn btn-ghost btn-sm eink-bordered shrink-0'
              >
                {aiProofreading ? (
                  <span className='flex items-center gap-1.5'>
                    <span className='loading loading-spinner loading-xs' />
                    {aiProgress ? `${_('校对中')} ${aiProgress}` : _('校对中...')}
                  </span>
                ) : (
                  _('AI 校对')
                )}
              </button>
            </SettingsRow>
            {aiLastCorrections.length > 0 && (
              <div className='border-base-300/60 bg-base-200/40 max-h-40 overflow-y-auto border-t px-4 py-2 text-xs'>
                <div className='text-base-content/70 mb-1.5 font-medium'>
                  {`${_('本次 AI 校准明细')}（${aiLastCorrections.length}）`}
                </div>
                <div className='space-y-1'>
                  {aiLastCorrections.map((item, idx) => (
                    <div
                      key={`${item.word}-${item.context ?? ''}-${idx}`}
                      className='flex flex-wrap items-baseline gap-x-2'
                    >
                      <span className='font-semibold'>{item.word}</span>
                      <span className='text-primary'>{`→ ${item.gloss}`}</span>
                      {item.context && (
                        <span className='text-base-content/50'>{`（${item.context}）`}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <SettingsRow
              label={_('刷新注音缓存')}
              description={_('清空本书旧缓存并使用内置古今汉语审音引擎按章异步重新生成注音')}
              disabled={!wordLensEnabled}
            >
              <button
                type='button'
                disabled={!wordLensEnabled || aiProofreading}
                onClick={async () => {
                  eventDispatcher.dispatch('toast', {
                    type: 'info',
                    message: _('正在刷新当前章节注音...'),
                  });
                  const { wordLensDB } = await import('@/services/wordlens/wordlensDB');
                  await wordLensDB.clearBook(bookKey);

                  const { refreshSectionGlosses, invalidateSectionGlossCache } = await import(
                    '@/app/reader/utils/wordlensSection'
                  );
                  const foliateView = useReaderStore.getState().getView(bookKey);
                  const contents = foliateView?.renderer?.getContents?.() || [];
                  const liveVs = getViewSettings(bookKey) || viewSettings;
                  for (const { doc, index } of contents) {
                    if (doc && appService) {
                      invalidateSectionGlossCache(doc);
                      await refreshSectionGlosses(doc, liveVs, {
                        appService,
                        bookKey,
                        sectionIndex: index,
                        bookLang: bookData?.book?.primaryLanguage,
                        appLang,
                        onGlossesChanged: () => {
                          eventDispatcher.dispatch('wordlens-glosses-changed', { bookKey });
                        },
                      });
                    }
                  }
                  eventDispatcher.dispatch('toast', {
                    type: 'success',
                    message: _('当前章节注音刷新完成！'),
                  });
                }}
                className='btn btn-contrast btn-sm shrink-0'
              >
                {_('刷新注音')}
              </button>
            </SettingsRow>
          </>
        )}
        <SettingsSwitchRow
          label={_('Auto-download')}
          checked={autoDownload}
          onChange={handleToggleAutoDownload}
        />
      </BoxedList>
    </div>
  );
};

export default WordLensPanel;
