import type { ForgeRunWriting } from '@sandforge/shared';

import { formatStoredDate } from './formatters';

/** Translate a key with interpolation, `i18n.t` or a page's own `t`. */
type Say = (key: string, options?: Record<string, unknown>) => string;

/** The words of a run at work, or of its removal, by where it was started. */
const WRITING_KEYS = {
  commandLine: {
    run: 'common.runWriting.commandLine',
    removal: 'common.runWriting.removalCommandLine',
  },
  editor: {
    run: 'common.runWriting.editor',
    removal: 'common.runWriting.removalEditor',
  },
} as const;

/** What an error carries as the run at work it is refused for, or nothing it can be named by. */
function writingOf(value: unknown): ForgeRunWriting | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { by, folder, said, since, pid, host } = value as Record<string, unknown>;
  switch (by) {
    case 'thisWindow':
      return { by };
    case 'unread':
      return typeof folder === 'string' && typeof said === 'string'
        ? { by, folder, said }
        : undefined;
    case 'commandLine':
    case 'editor':
      return typeof since === 'string' && typeof pid === 'number' && typeof host === 'string'
        ? (value as ForgeRunWriting)
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Which run still writes the journal of the one asked about, and when to try
 * again, from what the refusal carries under `writing`; `undefined` when it
 * names none. Said to go on from a sentence begun before it:
 * {@link runWritingSentence} says it alone.
 */
export function runWritingWords(value: unknown, t: Say): string | undefined {
  const writing = writingOf(value);
  if (!writing) return undefined;
  switch (writing.by) {
    case 'thisWindow':
      return t('common.runWriting.here');
    case 'unread':
      return t('common.runWriting.lockUnread', { folder: writing.folder, said: writing.said });
    default: {
      const { pid, host, lockFile } = writing;
      const said = t(WRITING_KEYS[writing.by][writing.removes ? 'removal' : 'run'], {
        since: formatStoredDate(writing.since, 'yyyy-MM-dd HH:mm') ?? t('common.dateUnknown'),
        // Ids, not counts: a process is never written 12,345.
        pid: String(pid),
        host,
      });
      return lockFile === undefined
        ? said
        : `${said} ${t('common.runWriting.lockLeft', { host, file: lockFile })}`;
    }
  }
}

/** The same, as a sentence of its own. */
export function runWritingSentence(value: unknown, t: Say): string | undefined {
  const said = runWritingWords(value, t);
  return said === undefined ? undefined : said.charAt(0).toUpperCase() + said.slice(1);
}
