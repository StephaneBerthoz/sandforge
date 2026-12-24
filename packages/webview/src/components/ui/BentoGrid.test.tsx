import type { ReactElement } from 'react';
import { describe, it, expect } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MotionProvider } from '../../motion/MotionProvider';
import { BentoGrid, BentoTile } from './BentoGrid';

/** The tile, once the pointer has entered it, under the panel's motion features. */
async function hovered(tile: ReactElement): Promise<HTMLElement> {
  render(<MotionProvider>{tile}</MotionProvider>);
  // The engine comes in a chunk of its own, once the panel is drawn.
  await act(async () => {
    await import('../../motion/features');
  });
  const element = screen.getByTestId('bento-tile');
  fireEvent.pointerEnter(element, { pointerType: 'mouse', isPrimary: true });
  return element;
}

describe('BentoGrid', () => {
  it('should render children', () => {
    render(
      <BentoGrid>
        <div>Child A</div>
        <div>Child B</div>
      </BentoGrid>,
    );
    expect(screen.getByText('Child A')).toBeDefined();
    expect(screen.getByText('Child B')).toBeDefined();
  });

  it('should apply grid class', () => {
    render(
      <BentoGrid>
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('grid');
  });

  it('should apply custom className', () => {
    render(
      <BentoGrid className="my-custom">
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('my-custom');
  });

  it('should default to 3 columns', () => {
    render(
      <BentoGrid>
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('lg:grid-cols-3');
  });

  it('should apply columns=4', () => {
    render(
      <BentoGrid columns={4}>
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('lg:grid-cols-4');
  });

  it('should apply gap sm', () => {
    render(
      <BentoGrid gap="sm">
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('gap-2');
  });

  it('should apply gap md by default', () => {
    render(
      <BentoGrid>
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('gap-4');
  });

  it('should apply gap lg', () => {
    render(
      <BentoGrid gap="lg">
        <div>Content</div>
      </BentoGrid>,
    );
    const grid = screen.getByTestId('bento-grid');
    expect(grid.className).toContain('gap-6');
  });
});

describe('BentoTile', () => {
  it('should render children', () => {
    render(<BentoTile>Tile content</BentoTile>);
    expect(screen.getByText('Tile content')).toBeDefined();
  });

  it('should have surface-1 bg and rounded-xl', () => {
    render(<BentoTile>Content</BentoTile>);
    const tile = screen.getByTestId('bento-tile');
    expect(tile.className).toContain('bg-surface-1');
    expect(tile.className).toContain('rounded-xl');
  });

  it('spans two columns from the breakpoint where the grid has two, one below it', () => {
    // Under sm the grid has one column: an unconditional span of two drew a
    // second one, and the tiles in it were 127 pixels wide in a 560-pixel panel
    // in English, 34 in German.
    render(<BentoTile colSpan={2}>Content</BentoTile>);
    const classes = screen.getByTestId('bento-tile').className.split(/\s+/);
    expect(classes).toContain('sm:col-span-2');
    expect(classes).not.toContain('col-span-2');
  });

  it.each([3, 4] as const)(
    'spans %i columns from lg, both of the sm grid between, and one below sm',
    (span) => {
      render(<BentoTile colSpan={span}>Content</BentoTile>);
      const classes = screen.getByTestId('bento-tile').className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(['sm:col-span-2', `lg:col-span-${span}`]));
      expect(classes.filter((c) => /^col-span-/.test(c))).toEqual([]);
    },
  );

  it('spans its one column at every width', () => {
    render(<BentoTile>Content</BentoTile>);
    expect(screen.getByTestId('bento-tile').className.split(/\s+/)).toContain('col-span-1');
  });

  it('should apply custom className', () => {
    render(<BentoTile className="tile-extra">Content</BentoTile>);
    const tile = screen.getByTestId('bento-tile');
    expect(tile.className).toContain('tile-extra');
  });

  it('lifts under the pointer, as Home and its checkpoint tile draw it', async () => {
    const tile = await hovered(<BentoTile>Content</BentoTile>);

    await waitFor(() => expect(tile.style.transform).toContain('scale'));
  });

  it('holds still under the pointer when it holds a working area', async () => {
    // DataOps, Automation and Reports put their forms and tables in one: the
    // panel grew some 6 px on each side and jumped each time the pointer
    // crossed its edge.
    const tile = await hovered(<BentoTile hover={false}>Content</BentoTile>);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(tile.style.transform).toBe('');
  });
});
