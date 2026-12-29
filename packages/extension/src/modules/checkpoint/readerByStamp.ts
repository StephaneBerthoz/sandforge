import { allKeepLastChange, readingByStamp, type Dated } from '../../core/common/readByStamp.js';
import type { CompositeReader } from './compositeQueries.js';

/** `reader`, each of its lanes read as {@link readingByStamp} reads an org. */
export function readerByStamp(reader: CompositeReader, objects: readonly Dated[]): CompositeReader {
  if (allKeepLastChange(objects)) return reader;
  return {
    lane: (options) => readingByStamp(reader.lane(options), objects),
    describe: (...asked) => reader.describe(...asked),
    tooling: (soql) => reader.tooling(soql),
    calls: () => reader.calls(),
  };
}
