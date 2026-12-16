import React, { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}));

vi.mock('@/components/Popup', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

describe('TranslatorPopup (custom Chinese dictionary lookup)', () => {
  const originalFetch = window.fetch;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    window.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('shows a fallback message when no Chinese characters are present', async () => {
    const { default: TranslatorPopup } = await import(
      '@/app/reader/components/annotator/TranslatorPopup'
    );
    render(
      <TranslatorPopup
        bookKey='book-1'
        text='hello'
        position={{ point: { x: 0, y: 0 } }}
        trianglePosition={{ point: { x: 0, y: 0 }, dir: 'up' }}
        popupWidth={300}
        popupHeight={200}
      />,
    );

    expect(await screen.findByText('未检测到中文字释义。')).toBeTruthy();
  });

  it('renders pinyin and definition for Chinese characters', async () => {
    window.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          detail: {
            pinyinList: [{ name: 'shuǐ' }],
            comprehensiveDefinition: [
              {
                pinyin: 'shuǐ',
                basicDefinition: [{ definition: '无色无味的液体' }],
              },
            ],
          },
        },
      }),
    }) as unknown as typeof fetch;

    const { default: TranslatorPopup } = await import(
      '@/app/reader/components/annotator/TranslatorPopup'
    );
    render(
      <TranslatorPopup
        bookKey='book-1'
        text='水'
        position={{ point: { x: 0, y: 0 } }}
        trianglePosition={{ point: { x: 0, y: 0 }, dir: 'up' }}
        popupWidth={300}
        popupHeight={200}
      />,
    );

    expect(await screen.findByText(/shuǐ/)).toBeTruthy();
    expect(await screen.findByText(/无色无味的液体/)).toBeTruthy();
  });
});
