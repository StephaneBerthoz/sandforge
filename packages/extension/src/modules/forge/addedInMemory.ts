/**
 * A run's journal read with lines nothing writes to it.
 *
 * What a removal finds of the calls a killed run had under way it keeps in the
 * journal, then plans from the journal. Its preview writes nothing, and said
 * what it found beside a plan made without it: the records of those calls were
 * missing from its counts, and what the org had dated anew as they landed read
 * as changed since the run, kept, where the removal run next deleted it. The
 * lines are held here in memory, after the file's own, and read as they would
 * be from the disk.
 */
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { linesOfText } from '../../core/common/fileLines.js';
import { memoryRunFile, type RunFile } from './ForgeRunStore.js';

/** Bytes of a file read at a time. */
const CHUNK = 1 << 16;

/** How a journal's file is read and added to: see `ForgeRunJournalDeps`. */
export interface JournalFiles {
  appendFile: (filePath: string, content: string) => Promise<void>;
  readLines: (filePath: string) => AsyncIterable<string>;
  openRunFile: (filePath: string) => RunFile;
  lastWrittenAt?: (filePath: string) => Date;
}

/** `file` followed by `added`, which takes what is added to it. */
function followedBy(file: RunFile, added: RunFile): RunFile {
  const own = file.size();
  return {
    size: () => own + added.size(),
    append: (text) => added.append(text),
    read: (offset, length) => {
      const fromFile = Math.min(Math.max(own - offset, 0), length);
      if (fromFile === length) return file.read(offset, length);
      const after = added.read(offset + fromFile - own, length - fromFile);
      return fromFile === 0 ? after : Buffer.concat([file.read(offset, fromFile), after]);
    },
    close: () => file.close(),
  };
}

/** The text of `file`, a chunk at a time; the file is closed however the reading ends. */
async function* textOf(file: RunFile): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  try {
    for (let offset = 0; offset < file.size(); offset += CHUNK) {
      yield decoder.write(file.read(offset, Math.min(CHUNK, file.size() - offset)));
    }
    yield decoder.end();
  } finally {
    file.close();
  }
}

/**
 * `files`, but for the one at `filePath`: what is added to it is held in
 * memory, and read after what it holds, by every reader of what is returned,
 * which dates it as the write it stands for would. The file itself is left as
 * it is.
 */
export function addedInMemory<Files extends JournalFiles>(files: Files, filePath: string): Files {
  const added = memoryRunFile();
  const isIt = (path: string): boolean => resolve(path) === resolve(filePath);
  const open = (path: string): RunFile => followedBy(files.openRunFile(path), added);
  return {
    ...files,
    appendFile: async (path, content) =>
      isIt(path) ? added.append(content) : files.appendFile(path, content),
    readLines: (path) => (isIt(path) ? linesOfText(textOf(open(path))) : files.readLines(path)),
    openRunFile: (path) => (isIt(path) ? open(path) : files.openRunFile(path)),
    lastWrittenAt: (path) =>
      isIt(path) && added.size() > 0 ? new Date() : (files.lastWrittenAt?.(path) ?? new Date()),
  };
}
