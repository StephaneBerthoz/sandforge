import React, { memo, useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { localDay } from '@sandforge/shared';
import { Copy, Download } from 'lucide-react';
import { cn } from '../../theme';
import { ProgressAnnouncer } from './ProgressBar';
import { withoutItsStatement } from '../../utils/quotedStatement';

/** Single log entry. */
export interface LogEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
}

/** Filter type for log entries. */
export type LogFilter = 'all' | 'error' | 'warn';

/** Props for LogStream component. */
export interface LogStreamProps {
  entries: LogEntry[];
  filter?: LogFilter;
  maxEntries?: number;
  autoScroll?: boolean;
  /** When true, hides the internal filter tab bar (parent provides its own). */
  hideFilterBar?: boolean;
  /**
   * Save the rendered log. Omitted hides the export control.
   *
   * Injected rather than done here: this is a `components/ui` primitive, and
   * reaching the extension host from one made every consumer's test need the
   * bridge mocked. The host is the only side that can actually save — see
   * `useFileSave` — so the page that owns a bridge connection passes it down.
   */
  onExport?: (filename: string, text: string) => void;
  /**
   * Say the errors as they come, at most one sentence every few seconds, for
   * a log that grows while it is on screen. The log itself is not read out.
   */
  announceErrors?: boolean;
  /**
   * A line as the screen shows it, in the interface language. Copied and saved,
   * the log stays as the run wrote it. Kept stable by its page: every line is
   * said again when it changes.
   */
  say?: (message: string) => string;
  className?: string;
}

const FILTER_TABS: { key: LogFilter; labelKey: string; testId: string }[] = [
  { key: 'all', labelKey: 'forgeRun.logFilterAll', testId: 'logstream-filter-all' },
  { key: 'error', labelKey: 'forgeRun.logFilterErrors', testId: 'logstream-filter-error' },
  { key: 'warn', labelKey: 'forgeRun.logFilterWarnings', testId: 'logstream-filter-warn' },
];

const levelColorClasses: Record<LogEntry['level'], string> = {
  info: 'text-text-secondary',
  warn: 'text-status-warning',
  error: 'text-status-error',
  debug: 'text-text-secondary',
};

/**
 * The level badge: its tint and the colour written on it, as one pair. The
 * description foreground falls under AA on a tint, so info and debug write in
 * the editor foreground there. `bg-text-secondary/20` compiled to nothing: a
 * bare var() token has no alpha, so the neutral tint is mixed from the
 * description foreground in place.
 */
const levelBadgeClasses: Record<LogEntry['level'], string> = {
  info: 'bg-[color-mix(in_srgb,var(--sf-text-secondary)_10%,transparent)] text-text-primary',
  warn: 'bg-status-warning/10 text-status-warning',
  error: 'bg-status-error/10 text-status-error',
  debug: 'bg-[color-mix(in_srgb,var(--sf-text-secondary)_10%,transparent)] text-text-primary',
};

/** Format a Unix-ms timestamp as HH:mm:ss. */
function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  return date.toTimeString().slice(0, 8);
}

/** Filter entries based on the active filter. Returns original array for 'all' (no copy). */
function filterEntries(entries: readonly LogEntry[], filter: LogFilter): readonly LogEntry[] {
  switch (filter) {
    case 'error':
      return entries.filter((e) => e.level === 'error');
    case 'warn':
      return entries.filter((e) => e.level === 'warn' || e.level === 'error');
    default:
      return entries;
  }
}

/** One line of the log, said once however many come after it. */
const LogLine = memo<{
  entry: LogEntry;
  /** The level, in the reader's language: the log exported keeps the code. */
  level: string;
  say?: (message: string) => string;
}>(({ entry, level, say }) => (
  <div data-testid="logstream-entry" className="flex items-baseline gap-2 py-0.5">
    <span className="text-text-secondary shrink-0">{formatTimestamp(entry.timestamp)}</span>
    <span
      className={cn(
        'px-1 rounded-sm text-[10px] uppercase font-medium shrink-0',
        levelBadgeClasses[entry.level],
      )}
    >
      {level}
    </span>
    <span className={levelColorClasses[entry.level]}>
      {say ? say(entry.message) : withoutItsStatement(entry.message)}
    </span>
  </div>
));
LogLine.displayName = 'LogLine';

/** Real-time scrollable log viewer with level-based filtering. */
export const LogStream: React.FC<LogStreamProps> = ({
  entries,
  filter: filterProp = 'all',
  maxEntries = 500,
  autoScroll = true,
  hideFilterBar = false,
  onExport,
  announceErrors = false,
  say,
  className,
}) => {
  const { t } = useTranslation();
  const [activeFilter, setActiveFilter] = useState<LogFilter>(filterProp);
  const scrollRef = useRef<HTMLDivElement>(null);
  const userScrolledUpRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  // Sync external filter prop changes to internal state
  useEffect(() => {
    setActiveFilter(filterProp);
  }, [filterProp]);

  const trimmedEntries = useMemo(() => entries.slice(-maxEntries), [entries, maxEntries]);

  const visibleEntries = useMemo(
    () => filterEntries(trimmedEntries, activeFilter),
    [trimmedEntries, activeFilter],
  );

  const errorEntries = useMemo(() => entries.filter((e) => e.level === 'error'), [entries]);
  const latestError = errorEntries[errorEntries.length - 1];
  const latestSaid = latestError && (say ? say(latestError.message) : latestError.message);

  /** Detect when user scrolls away from bottom. */
  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    const atBottom = scrollHeight - scrollTop - clientHeight < 20;
    userScrolledUpRef.current = !atBottom;
  }, []);

  useEffect(() => {
    if (autoScroll && scrollRef.current && !userScrolledUpRef.current) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
        rafRef.current = null;
      });
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [visibleEntries, autoScroll]);

  return (
    <div
      data-testid="logstream"
      className={cn(
        'bg-surface-0 rounded-xl border border-subtle overflow-hidden flex flex-col',
        className,
      )}
    >
      {/* Filter tabs */}
      {!hideFilterBar && (
        <div className="flex gap-2 px-3 py-2 border-b border-subtle">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              data-testid={tab.testId}
              aria-pressed={activeFilter === tab.key}
              onClick={() => setActiveFilter(tab.key)}
              className={cn(
                'px-2 py-1 text-xs transition-colors',
                activeFilter === tab.key
                  ? 'text-text-primary font-semibold border-b-2 border-forge'
                  : 'text-text-secondary hover:text-text-primary',
              )}
            >
              {t(tab.labelKey)}
            </button>
          ))}
        </div>
      )}

      {/* Toolbar: Copy All / Export */}
      {entries.length > 0 && (
        <div className="flex items-center gap-1 px-3 py-1 border-b border-subtle">
          <button
            type="button"
            data-testid="logstream-copy-all"
            onClick={async () => {
              const text = visibleEntries
                .map(
                  (e) =>
                    `[${formatTimestamp(e.timestamp)}] [${e.level.toUpperCase()}] ${e.message}`,
                )
                .join('\n');
              await navigator.clipboard.writeText(text);
            }}
            className="flex items-center gap-1 px-2 py-0.5 text-[10px] text-text-secondary hover:text-text-primary transition-colors rounded-sm hover:bg-surface-2"
            title={t('forgeRun.copyAllLogs')}
          >
            <Copy size={10} />
            {t('forgeRun.copyAllLogs')}
          </button>
          {/* Hidden when nobody can save: a control that cannot do its job is
              the failure this whole change removes. */}
          {onExport && (
            <button
              type="button"
              data-testid="logstream-export"
              onClick={() => {
                const text = visibleEntries
                  .map(
                    (e) =>
                      `[${formatTimestamp(e.timestamp)}] [${e.level.toUpperCase()}] ${e.message}`,
                  )
                  .join('\n');
                // Saved by the host: a webview is sandboxed without
                // `allow-downloads`, so this click frequently wrote nothing.
                onExport?.(`forge-logs-${localDay()}.log`, text);
              }}
              className="flex items-center gap-1 px-2 py-0.5 text-[10px] text-text-secondary hover:text-text-primary transition-colors rounded-sm hover:bg-surface-2"
              title={t('forgeRun.exportLogs')}
            >
              <Download size={10} />
              {t('forgeRun.exportLogs')}
            </button>
          )}
        </div>
      )}

      {/* What a screen reader hears of the log: its errors, throttled as the
          progress is. */}
      {announceErrors && (
        <ProgressAnnouncer
          message={
            latestSaid !== undefined
              ? t('a11y.logErrors', { count: errorEntries.length, latest: latestSaid })
              : ''
          }
          testId="logstream-errors-status"
        />
      )}

      {/* Log entries. A log, to be browsed, but silent: role="log" is polite
          by default, and a run's log gained a line about ten times a second,
          each read aloud over the progress announcer that exists to throttle
          them. */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="off"
        className="overflow-y-auto flex-1 min-h-0 p-2 font-mono text-xs"
      >
        {visibleEntries.length === 0 ? (
          <p data-testid="logstream-empty" className="text-text-secondary text-center py-4">
            {t('common.noLogEntries')}
          </p>
        ) : (
          visibleEntries.map((entry) => (
            <LogLine
              key={entry.id}
              entry={entry}
              level={t(`common.logLevel.${entry.level}`)}
              say={say}
            />
          ))
        )}
      </div>
    </div>
  );
};
