import React from 'react';
import { m } from 'framer-motion';
import { cn } from '../../theme';
import { cardHover, SPRING } from '../../motion/presets';

/** Props for the BentoGrid container. */
export interface BentoGridProps {
  /** Number of columns at the lg breakpoint. */
  columns?: 1 | 2 | 3 | 4;
  /** Gap between tiles: sm (gap-2), md (gap-4), lg (gap-6). */
  gap?: 'sm' | 'md' | 'lg';
  /** Grid children (typically BentoTile components). */
  children: React.ReactNode;
  /** Additional CSS classes for the grid container. */
  className?: string;
}

/** Props for a BentoTile card within a BentoGrid. */
export interface BentoTileProps {
  /** Number of columns this tile spans (1-4). */
  colSpan?: 1 | 2 | 3 | 4;
  /** Number of rows this tile spans (1-2). */
  rowSpan?: 1 | 2;
  /** Tile content. */
  children: React.ReactNode;
  /** Additional CSS classes for the tile. */
  className?: string;
  /**
   * Whether the tile lifts under the pointer (true by default). A tile that
   * holds a page's working area — forms, tables, confirmations — turns it
   * off: scaled by 1% and raised by 2 px, the panel grew some 6 px on each
   * side, jumped, and redrew its text scaled each time the pointer crossed
   * its edge.
   */
  hover?: boolean;
}

/** Tailwind gap class lookup by size token. */
const gapClass: Record<string, string> = {
  sm: 'gap-2',
  md: 'gap-4',
  lg: 'gap-6',
};

/** Tailwind lg:grid-cols-N class lookup. */
const columnsClass: Record<number, string> = {
  1: 'lg:grid-cols-1',
  2: 'lg:grid-cols-2',
  3: 'lg:grid-cols-3',
  4: 'lg:grid-cols-4',
};

/**
 * Tailwind col-span-N class lookup, each span taken from the breakpoint where
 * the grid has the columns for it: two from sm, more from lg, a tile wider
 * than the sm grid spanning both of its columns there. Under sm the grid has
 * one column, and a span of two drew a second one anyway: Home's hero tile
 * left the tiles beside it 127 pixels wide in a 560-pixel panel in English,
 * 34 in German, a word a line.
 */
const colSpanClass: Record<number, string> = {
  1: 'col-span-1',
  2: 'sm:col-span-2',
  3: 'sm:col-span-2 lg:col-span-3',
  4: 'sm:col-span-2 lg:col-span-4',
};

/** Tailwind row-span-N class lookup. */
const rowSpanClass: Record<number, string> = {
  1: 'row-span-1',
  2: 'row-span-2',
};

/**
 * Responsive CSS-grid container for a bento-style tile layout.
 * Defaults to 3 columns at lg, 2 at sm, and 1 on mobile.
 */
export const BentoGrid: React.FC<BentoGridProps> = ({
  columns = 3,
  gap = 'md',
  children,
  className,
}) => {
  return (
    <div
      data-testid="bento-grid"
      className={cn(
        'grid grid-cols-1 sm:grid-cols-2',
        columnsClass[columns],
        gapClass[gap],
        className,
      )}
    >
      {children}
    </div>
  );
};

/**
 * Animated tile card for use inside a BentoGrid.
 * Uses framer-motion cardHover preset for hover lift effect, unless `hover`
 * is false.
 */
export const BentoTile: React.FC<BentoTileProps> = ({
  colSpan = 1,
  rowSpan = 1,
  children,
  className,
  hover = true,
}) => {
  return (
    <m.div
      data-testid="bento-tile"
      className={cn(
        'bg-surface-1 rounded-xl border border-subtle p-4',
        colSpanClass[colSpan],
        rowSpanClass[rowSpan],
        className,
      )}
      whileHover={hover ? cardHover.whileHover : undefined}
      transition={SPRING}
    >
      {children}
    </m.div>
  );
};
