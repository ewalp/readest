'use client';

import { useEffect, useRef, useMemo, memo, createContext, useContext, type FC } from 'react';
import {
  ActionBarPrimitive,
  AssistantIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAssistantState,
  useThreadViewport,
  useThread,
  useAssistantRuntime,
} from '@assistant-ui/react';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { useSidebarStore } from '@/store/sidebarStore';
import {
  ArrowUpIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
  Trash2Icon,
  Radar,
} from 'lucide-react';

import { MarkdownText } from './MarkdownText';
import { RoseCurveLoader } from './RoseCurveLoader';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/utils/tailwind';
import type { SourceItem } from '@/services/ai/adapters/reedySourceStore';

interface ThreadProps {
  sources?: SourceItem[];
  /** Invoked when a source row is clicked. Reedy passes the CFI to the reader's goTo. */
  onSourceClick?: (source: SourceItem) => void;
  onClear?: () => void;
  onResetIndex?: () => void;
  isLoadingHistory?: boolean;
  hasActiveConversation?: boolean;
}

/**
 * Carries the per-thread presentation props down to the assistant message slot
 * WITHOUT putting them on the `components` object handed to
 * `ThreadPrimitive.Messages`.
 *
 * Why this indirection exists — the "mermaid diagram blinks" bug
 * --------------------------------------------------------------
 * assistant-ui compares the `components` prop by IDENTITY
 * (`isComponentsSame`, a plain `===` per slot). Any inline arrow function in
 * that object is a new function every render, and React treats a new function
 * identity at the same tree position as a DIFFERENT component type — so it
 * unmounts the old subtree and mounts a fresh one.
 *
 * That remount threw away MermaidBlock's `svg` state, emptying the diagram,
 * and started its 500ms debounce + full `mermaid.render()` again, which is
 * exactly the "diagram vanishes for a second or two and then comes back"
 * symptom. It fired on every parent re-render: page turns, progress saves,
 * theme changes, notebook resizes — and got worse the longer the session ran
 * because more messages meant more subtrees to tear down each time.
 *
 * Keeping the slot as a module-level component and sourcing the values from
 * context makes the `components` object a stable constant, so assistant-ui's
 * identity check finally holds and messages never remount.
 */
interface AssistantMessageSlotValue {
  sources: SourceItem[];
  onSourceClick?: (source: SourceItem) => void;
  fontSize: number;
}

const AssistantMessageSlotContext = createContext<AssistantMessageSlotValue>({
  sources: [],
  fontSize: 14,
});

/**
 * Module-level constant so `MessagePrimitive.Parts` sees the same object on
 * every render. `MarkdownText` itself is already a stable module-level memo
 * component; the object literal was the only per-render allocation.
 */
const MARKDOWN_PART_COMPONENTS = { Text: MarkdownText };

const LoadingOverlay: FC<{ isVisible: boolean }> = ({ isVisible }) => {
  return (
    <div
      className={cn(
        'absolute inset-0 z-20 flex items-center justify-center',
        'bg-base-100/60 backdrop-blur-xs',
        'transition-all duration-300 ease-out',
        isVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <div className='bg-base-content/10 size-8 animate-pulse rounded-full' />
    </div>
  );
};

const ScrollToBottomButton: FC = () => {
  const isAtBottom = useThreadViewport((v) => v.isAtBottom);
  const lastMessageRole = useThread((t) => t.messages.at(-1)?.role);
  const isRunning = useThread((t) => t.isRunning);

  // Don't show button if last message is user with no AI response yet
  if (lastMessageRole === 'user' && !isRunning) return null;

  return (
    <ThreadPrimitive.ScrollToBottom
      className={cn(
        'absolute bottom-4 left-1/2 z-10',
        'flex items-center justify-center rounded-full p-2',
        'bg-base-300 text-base-content',
        'hover:bg-base-200',
        'border-base-content/10 border',
        'shadow-xs',
        'active:scale-[0.97]',
        'transition-[opacity,filter,transform] duration-150 ease-out',
        isAtBottom
          ? 'pointer-events-none -translate-x-1/2 scale-90 opacity-0 blur-xs'
          : '-translate-x-1/2 scale-100 opacity-100 blur-0',
      )}
      style={{
        animation: isAtBottom ? 'none' : 'subtleBounce 2.5s ease-in-out infinite',
      }}
      aria-hidden={isAtBottom}
      aria-label='Scroll to bottom'
    >
      <ChevronDownIcon className='size-4' />
      <style>{`
        @keyframes subtleBounce {
          0%, 100% { transform: translateX(-50%) translateY(0); }
          50% { transform: translateX(-50%) translateY(1px); }
        }
      `}</style>
    </ThreadPrimitive.ScrollToBottom>
  );
};

export const Thread: FC<ThreadProps> = ({
  sources = [],
  onSourceClick,
  onClear,
  onResetIndex,
  isLoadingHistory = false,
  hasActiveConversation = false,
}) => {
  // Per-field selectors (not `useStore()` destructuring): the reader writes
  // these stores on page turns, saves and theme changes, and a whole-store
  // subscription made every one of those re-render the whole thread — the
  // trigger side of the "mermaid diagram blinks" bug. See the comment on
  // AssistantMessageSlotContext for the remount side.
  const aiFontSize = useSettingsStore((s) => s.settings?.aiSettings?.fontSize);
  const aiUseBookTheme = useSettingsStore((s) => s.settings?.aiSettings?.useBookTheme);
  const themeCode = useThemeStore((s) => s.themeCode);
  const sideBarBookKey = useSidebarStore((s) => s.sideBarBookKey);
  const assistantRuntime = useAssistantRuntime();

  const fontSize = aiFontSize || 14;
  const useBookTheme = aiUseBookTheme ?? true;

  // Stable identity: assistant-ui's memo on ThreadPrimitive.Messages only
  // bails out when every slot keeps the same function reference.
  const threadMessageComponents = useMemo(
    () => ({ UserMessage, EditComposer, AssistantMessage: AssistantMessageSlot }),
    [],
  );
  const assistantSlotValue = useMemo<AssistantMessageSlotValue>(
    () => ({ sources, onSourceClick, fontSize }),
    [sources, onSourceClick, fontSize],
  );

  // Calculate theme variables if we need to match book theme
  const themeStyles = useMemo(() => {
    if (!useBookTheme || !sideBarBookKey) return {};

    // We try to get the theme from the book's view settings
    // But since we can't easily access the internal state of FoliateViewer from here
    // We'll use the current global theme/custom theme logic which matches what the reader uses
    // This might not perfectly match if the book has specific overrides but should be close enough
    // for most cases where the user just wants the background to match

    return {
      '--thread-bg': themeCode.bg,
      '--thread-fg': themeCode.fg,
      '--thread-primary': themeCode.primary,
    } as React.CSSProperties;
  }, [useBookTheme, sideBarBookKey, themeCode]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const isInitialMount = useRef(true);
  const messageCount = useThread((t) => t.messages.length);
  const lastMessageRole = useThread((t) => t.messages.at(-1)?.role);
  const isRunning = useThread((t) => t.isRunning);

  const showLoading = isLoadingHistory && hasActiveConversation;

  useEffect(() => {
    if (isInitialMount.current && messageCount > 0 && viewportRef.current) {
      isInitialMount.current = false;
      requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        if (viewport) {
          viewport.scrollTop = viewport.scrollHeight;
        }
      });
    }
  }, [messageCount]);

  useEffect(() => {
    if (lastMessageRole === 'user' && viewportRef.current && !isInitialMount.current) {
      requestAnimationFrame(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;

        const messages = viewport.querySelectorAll('[data-message-role="user"]');
        const lastUserMessage = messages[messages.length - 1];
        if (lastUserMessage) {
          lastUserMessage.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
          });
        }
      });
    }
  }, [messageCount, lastMessageRole]);

  const getSpacerHeight = () => {
    if (lastMessageRole === 'user' && !isRunning) {
      return 'min-h-8';
    }
    if (isRunning) {
      return 'min-h-[50vh]';
    }
    if (lastMessageRole === 'assistant') {
      return 'min-h-4';
    }
    return 'min-h-4';
  };

  return (
    <AssistantMessageSlotContext.Provider value={assistantSlotValue}>
      <ThreadPrimitive.Root
        className={cn(
          'relative flex h-full w-full flex-col items-stretch px-3',
          !useBookTheme && 'bg-base-100',
        )}
        style={{
          ...themeStyles,
          backgroundColor: useBookTheme ? 'var(--thread-bg, var(--base-100))' : undefined,
          color: useBookTheme ? 'var(--thread-fg, var(--base-content))' : undefined,
        }}
      >
        <LoadingOverlay isVisible={showLoading} />

        {messageCount === 0 && (
          <div className='animate-in fade-in flex h-full flex-col items-center justify-center duration-300'>
            <div className='bg-base-content/10 mb-4 rounded-full p-3'>
              <BookOpenIcon className='text-base-content size-6' />
            </div>
            <h3 className='text-base-content mb-1 text-sm font-medium'>Ask about this book</h3>
            <p className='text-base-content/60 mb-4 text-xs'>
              Get answers based on the book content
            </p>

            <button
              type='button'
              onClick={() => {
                assistantRuntime.thread.append({
                  role: 'user',
                  content: [
                    {
                      type: 'text',
                      text: '【本章导读雷达】请根据当前章节内容，提出3个能够激发阅读兴趣、值得深思的核心或者悬念问题，不要剧透。',
                    },
                  ],
                });
              }}
              className='btn border-base-content/20 bg-base-100 hover:bg-base-200 text-base-content mb-6 shadow-sm btn-sm gap-2 rounded-full font-medium'
            >
              <Radar className='size-4 text-primary' />
              提取本章导读雷达
            </button>

            <Composer onClear={onClear} onResetIndex={onResetIndex} />
          </div>
        )}

        <AssistantIf condition={(s) => s.thread.isEmpty === false}>
          <div
            className={cn(
              'relative min-h-0 flex-1 transition-opacity duration-300',
              showLoading ? 'opacity-0' : 'opacity-100',
            )}
          >
            <ThreadPrimitive.Viewport
              ref={viewportRef}
              autoScroll={false}
              className='absolute inset-0 flex flex-col overflow-y-auto scroll-smooth pt-2'
            >
              <ThreadPrimitive.Messages components={threadMessageComponents} />
              <p className='text-base-content/40 mx-auto w-full p-1 text-center text-[10px]'>
                AI can make mistakes. Verify with the book.
              </p>
              <div
                className={cn('flex-shrink transition-all duration-300', getSpacerHeight())}
                aria-hidden='true'
              />
            </ThreadPrimitive.Viewport>

            <ScrollToBottomButton />
          </div>

          <Composer onClear={onClear} onResetIndex={onResetIndex} />
        </AssistantIf>
      </ThreadPrimitive.Root>
    </AssistantMessageSlotContext.Provider>
  );
};

interface ComposerProps {
  onClear?: () => void;
  onResetIndex?: () => void;
}

const Composer: FC<ComposerProps> = ({ onClear, onResetIndex }) => {
  const isEmpty = useAssistantState((s) => s.composer.isEmpty);
  const isRunning = useAssistantState((s) => s.thread.isRunning);

  return (
    <ComposerPrimitive.Root
      className='group/composer animate-in fade-in slide-in-from-bottom-2 mx-auto mb-2 w-full duration-300'
      data-empty={isEmpty}
      data-running={isRunning}
    >
      <div className='bg-base-200 ring-base-content/10 focus-within:ring-base-content/20 overflow-hidden rounded-2xl shadow-xs ring-1 ring-inset transition-all duration-200'>
        <div className='flex items-end gap-0.5 p-1.5'>
          {onClear && (
            <button
              type='button'
              onClick={onClear}
              className='text-base-content hover:bg-base-300 mb-0.5 flex size-7 shrink-0 items-center justify-center rounded-full transition-colors'
              aria-label='Clear chat'
            >
              <Trash2Icon className='size-3.5' />
            </button>
          )}

          {onResetIndex && (
            <button
              type='button'
              onClick={onResetIndex}
              className='text-base-content hover:bg-base-300 mb-0.5 flex size-7 shrink-0 items-center justify-center rounded-full transition-colors'
              title='Re-index book'
              aria-label='Re-index book'
            >
              <RefreshCwIcon className='size-3.5' />
            </button>
          )}

          <ComposerPrimitive.Input
            placeholder='Ask about this book...'
            rows={1}
            className='text-base-content placeholder:text-base-content/40 my-1 h-5 max-h-[200px] min-w-0 flex-1 resize-none bg-transparent text-sm leading-5 outline-hidden'
          />

          <div className='bg-base-content text-base-100 relative mb-0.5 size-7 shrink-0 rounded-full'>
            <ComposerPrimitive.Send className='absolute inset-0 flex items-center justify-center transition-all duration-300 ease-out group-data-[empty=true]/composer:scale-0 group-data-[running=true]/composer:scale-0 group-data-[empty=true]/composer:opacity-0 group-data-[running=true]/composer:opacity-0'>
              <ArrowUpIcon className='size-3.5' />
            </ComposerPrimitive.Send>

            <ComposerPrimitive.Cancel className='absolute inset-0 flex items-center justify-center transition-all duration-300 ease-out group-data-[running=false]/composer:scale-0 group-data-[running=false]/composer:opacity-0'>
              <SquareIcon className='size-3' fill='currentColor' />
            </ComposerPrimitive.Cancel>

            {/* Placeholder when empty and not running */}
            <div className='absolute inset-0 flex items-center justify-center transition-all duration-300 ease-out group-data-[empty=false]/composer:scale-0 group-data-[running=true]/composer:scale-0 group-data-[empty=false]/composer:opacity-0 group-data-[running=true]/composer:opacity-0'>
              <ArrowUpIcon className='size-3.5 opacity-40' />
            </div>
          </div>
        </div>
      </div>
    </ComposerPrimitive.Root>
  );
};

interface AssistantMessageProps {
  sources?: SourceItem[];
  onSourceClick?: (source: SourceItem) => void;
  fontSize?: number;
}

/**
 * Module-level, memoized slot for `ThreadPrimitive.Messages.components.AssistantMessage`.
 *
 * MUST stay a stable reference (no inline arrow in the `components` object —
 * see AssistantMessageSlotContext for the full rationale). Reads its
 * per-thread props from context so it can stay a module-level component
 * while still seeing current sources/fontSize.
 */
const AssistantMessageSlot: FC = memo(function AssistantMessageSlot() {
  const { sources, onSourceClick, fontSize } = useContext(AssistantMessageSlotContext);
  return <AssistantMessage sources={sources} onSourceClick={onSourceClick} fontSize={fontSize} />;
});

const AssistantMessage: FC<AssistantMessageProps> = ({
  sources = [],
  onSourceClick,
  fontSize = 14,
}) => {
  return (
    <MessagePrimitive.Root className='group/message animate-in fade-in slide-in-from-bottom-1 relative mx-auto mb-1 flex w-full flex-col pb-0.5 duration-200'>
      <div className='flex flex-col items-start'>
        <div className='w-full max-w-none'>
          <div
            className='prose prose-xs max-w-none select-text'
            style={
              {
                fontSize: `${fontSize}px`,
                lineHeight: 1.6,
                // Override tailwind prose colors if using book theme
                color: 'inherit',
                '--tw-prose-body': 'inherit',
                '--tw-prose-headings': 'inherit',
                '--tw-prose-lead': 'inherit',
                '--tw-prose-links': 'var(--thread-primary, inherit)',
                '--tw-prose-bold': 'inherit',
                '--tw-prose-counters': 'inherit',
                '--tw-prose-bullets': 'inherit',
                '--tw-prose-hr': 'inherit',
                '--tw-prose-quotes': 'inherit',
                '--tw-prose-quote-borders': 'inherit',
                '--tw-prose-captions': 'inherit',
                '--tw-prose-code': 'inherit',
                '--tw-prose-pre-code': 'inherit',
                '--tw-prose-pre-bg': 'transparent',
                '--tw-prose-th-borders': 'inherit',
                '--tw-prose-td-borders': 'inherit',
              } as React.CSSProperties
            }
          >
            <MessagePrimitive.Parts components={MARKDOWN_PART_COMPONENTS} />
            <AssistantIf condition={(s) => s.message.status?.type === 'running'}>
              <div className='mt-3 flex items-center gap-2.5 text-primary/80'>
                <RoseCurveLoader size={24} k={5} particleCount={8} />
                <span className='text-base-content/40 text-xs tracking-wider animate-pulse'>
                  AI is responding...
                </span>
              </div>
            </AssistantIf>
          </div>
        </div>

        <AssistantIf condition={(s) => s.message.status?.type !== 'running'}>
          <div className='animate-in fade-in mt-0.5 flex h-6 w-full items-center justify-start gap-0.5 duration-300'>
            <ActionBarPrimitive.Root className='-ml-1 flex items-center gap-0.5'>
              <BranchPicker />
              {sources.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type='button'
                      className='btn btn-ghost btn-xs text-base-content/60 gap-1 font-normal'
                      aria-label='View sources'
                    >
                      <BookOpenIcon className='size-3' />
                      Sources
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align='start'
                    className='bg-base-100 border-base-content/10 w-80 p-2'
                  >
                    <div className='text-base-content/60 mb-2 px-1 text-[11px] font-semibold'>
                      Sources from book
                    </div>
                    <div className='flex flex-col gap-1.5'>
                      {sources.map((source, i) => {
                        const clickable = !!source.cfi && !!onSourceClick;
                        const baseClass =
                          'border-base-content/10 bg-base-200/50 rounded-lg border px-2 py-1.5 text-[11px]';
                        const content = (
                          <>
                            <div className='text-base-content font-medium'>
                              {source.chapterTitle || `Section ${source.sectionIndex + 1}`}
                            </div>
                            <div className='text-base-content/60 mt-0.5 line-clamp-3'>
                              {source.text}
                            </div>
                          </>
                        );
                        if (clickable) {
                          return (
                            <button
                              type='button'
                              key={source.id || i}
                              className={cn(
                                baseClass,
                                'hover:bg-base-200 text-start transition-colors',
                              )}
                              onClick={() => onSourceClick?.(source)}
                            >
                              {content}
                            </button>
                          );
                        }
                        return (
                          <div key={source.id || i} className={baseClass}>
                            {content}
                          </div>
                        );
                      })}
                    </div>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <ActionBarPrimitive.Reload className='text-base-content/40 hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'>
                <RefreshCwIcon className='size-3' />
              </ActionBarPrimitive.Reload>
              <ActionBarPrimitive.Copy className='text-base-content/40 hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'>
                <AssistantIf condition={({ message }) => message.isCopied}>
                  <CheckIcon className='size-3' />
                </AssistantIf>
                <AssistantIf condition={({ message }) => !message.isCopied}>
                  <CopyIcon className='size-3' />
                </AssistantIf>
              </ActionBarPrimitive.Copy>
            </ActionBarPrimitive.Root>
          </div>
        </AssistantIf>
      </div>
    </MessagePrimitive.Root>
  );
};

const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      className='group/message animate-in fade-in slide-in-from-bottom-1 relative mx-auto mb-1 flex w-full flex-col pb-0.5 duration-200'
      data-message-role='user'
    >
      <div className='flex flex-col items-end'>
        <div className='border-base-content/10 bg-base-200 text-base-content relative max-w-[90%] rounded-2xl rounded-br-md border px-3 py-2'>
          <div className='prose prose-xs text-base-content [&_*]:!text-base-content select-text'>
            <MessagePrimitive.Parts components={MARKDOWN_PART_COMPONENTS} />
          </div>
        </div>
        <div className='mt-0.5 flex h-6 items-center justify-end gap-0.5'>
          <ActionBarPrimitive.Root className='flex items-center gap-0.5'>
            <ActionBarPrimitive.Edit className='text-base-content/40 hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'>
              <PencilIcon className='size-3' />
            </ActionBarPrimitive.Edit>
            <ActionBarPrimitive.Copy className='text-base-content/40 hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'>
              <AssistantIf condition={({ message }) => message.isCopied}>
                <CheckIcon className='size-3' />
              </AssistantIf>
              <AssistantIf condition={({ message }) => !message.isCopied}>
                <CopyIcon className='size-3' />
              </AssistantIf>
            </ActionBarPrimitive.Copy>
          </ActionBarPrimitive.Root>
        </div>
      </div>
    </MessagePrimitive.Root>
  );
};

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root className='mx-auto flex w-full flex-col py-2'>
      <ComposerPrimitive.Root className='border-base-content/10 bg-base-200 ml-auto flex w-full max-w-[90%] flex-col overflow-hidden rounded-2xl border'>
        <ComposerPrimitive.Input className='text-base-content min-h-10 w-full resize-none bg-transparent p-3 text-sm outline-hidden' />
        <div className='mx-2 mb-2 flex items-center gap-1.5 self-end'>
          <ComposerPrimitive.Cancel asChild>
            <Button variant='ghost' size='sm' className='h-7 px-2 text-xs'>
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send asChild>
            <Button size='sm' className='h-7 px-2 text-xs'>
              Update
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<{ className?: string }> = ({ className }) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn('text-base-content/40 mr-0.5 inline-flex items-center text-[10px]', className)}
    >
      <BranchPickerPrimitive.Previous asChild>
        <button
          type='button'
          className='hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'
        >
          <ChevronLeftIcon className='size-3' />
        </button>
      </BranchPickerPrimitive.Previous>
      <span className='font-medium'>
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <button
          type='button'
          className='hover:bg-base-200 hover:text-base-content flex size-6 items-center justify-center rounded-full transition-colors'
        >
          <ChevronRightIcon className='size-3' />
        </button>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
