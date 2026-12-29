import { Suspense } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

/** The stand-in notes when its module is evaluated, which happens once a file. */
const evaluated = vi.hoisted(() => new Set<string>());

vi.mock('./SyncNoteLines', () => {
  evaluated.add('SyncNoteLines');
  return { SyncNoteLines: () => <div data-testid="noted">noted</div> };
});

import { SyncNoteLines, preloadNoteLines } from './syncNoteParts';

describe('preloadNoteLines', () => {
  it('draws the notes of a run, fetched ahead, with its results, without their fallback', async () => {
    expect(evaluated.has('SyncNoteLines')).toBe(false);
    preloadNoteLines();
    await vi.waitFor(() => expect(evaluated.has('SyncNoteLines')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    render(
      <Suspense fallback={<div data-testid="loading" />}>
        <SyncNoteLines notes={['The watermark could not be saved.']} testId="notes" />
      </Suspense>,
    );

    expect(screen.queryByTestId('loading')).toBeNull();
    expect(screen.getByTestId('noted')).toBeDefined();
  });
});
