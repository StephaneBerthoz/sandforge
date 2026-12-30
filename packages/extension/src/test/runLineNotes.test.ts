import { describe, expect, it } from 'vitest';
import { runOperationWords } from '@sandforge/shared';
import { keyOfPart, NOTES_WRITTEN } from './runLineNotes.js';

describe('the notes the lines of a run end on', () => {
  it.each(NOTES_WRITTEN)('are told part by part, to the end of "%s"', (text, parts) => {
    const words = runOperationWords(text);
    expect(words?.parts?.map(({ key }) => key)).toEqual(parts.map(keyOfPart));
    expect(words?.asWritten).toBeUndefined();
  });
});
