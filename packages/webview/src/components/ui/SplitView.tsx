import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { m } from 'framer-motion';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { cn } from '../../theme';
import { SPRING } from '../../motion/presets';

/** Props for SplitView master/detail layout. */
export interface SplitViewProps {
  /** Content rendered in the left (main) panel. */
  left: React.ReactNode;
  /** Content rendered in the right (detail) panel. */
  right: React.ReactNode;
  /** Width ratio between left and right panels. */
  ratio?: '50/50' | '60/40' | '70/30';
  /** Whether the right panel is collapsed. Absent, the split view holds it, open at first. */
  rightCollapsed?: boolean;
  /** Callback fired when the toggle button is clicked. */
  onToggleRight?: () => void;
  /**
   * The item of the left panel the right one shows, by its id or its name:
   * another one chosen unfolds the panel the split view holds.
   */
  selected?: string | null;
  /** Additional CSS classes for the root container. */
  className?: string;
}

/** Tailwind basis classes for left panel per ratio. */
const leftBasisClass: Record<string, string> = {
  '50/50': 'basis-1/2',
  '60/40': 'basis-3/5',
  '70/30': 'basis-7/12',
};

/** Tailwind basis classes for right panel per ratio. */
const rightBasisClass: Record<string, string> = {
  '50/50': 'basis-1/2',
  '60/40': 'basis-2/5',
  '70/30': 'basis-5/12',
};

/**
 * Master/detail split layout, whose right panel folds. Folded, the panel is
 * hidden and stays mounted: what was typed or chosen in it is there again
 * once it unfolds, by its button or by another item chosen on the left.
 */
export const SplitView: React.FC<SplitViewProps> = ({
  left,
  right,
  ratio = '60/40',
  rightCollapsed,
  onToggleRight,
  selected = null,
  className,
}) => {
  const { t } = useTranslation();
  const [ownCollapsed, setOwnCollapsed] = useState(false);
  const [shown, setShown] = useState(selected);
  if (selected !== shown) {
    setShown(selected);
    if (selected !== null) setOwnCollapsed(false);
  }
  const collapsed = rightCollapsed ?? ownCollapsed;
  return (
    <div className={cn('flex h-full', className)} data-testid="splitview">
      {/* Left (main) panel */}
      <div
        className={cn('flex-1 min-w-0 overflow-auto', leftBasisClass[ratio])}
        data-testid="splitview-left"
      >
        {left}
      </div>

      {/* Toggle button */}
      <button
        type="button"
        className="relative z-10 flex items-center justify-center w-6 shrink-0 hover:bg-(--vscode-list-hoverBackground,#2a2d2e) transition-colors"
        onClick={() => {
          if (rightCollapsed === undefined) setOwnCollapsed(!collapsed);
          onToggleRight?.();
        }}
        data-testid="splitview-toggle"
        aria-expanded={!collapsed}
        aria-label={collapsed ? t('a11y.expandRightPanel') : t('a11y.collapseRightPanel')}
      >
        {collapsed ? <PanelRightOpen size={14} /> : <PanelRightClose size={14} />}
      </button>

      {/* Right (detail) panel */}
      <m.div
        className={cn('overflow-auto border-l border-subtle', rightBasisClass[ratio])}
        hidden={collapsed}
        initial={false}
        animate={{ opacity: collapsed ? 0 : 1 }}
        transition={SPRING}
        data-testid="splitview-right"
      >
        {right}
      </m.div>
    </div>
  );
};
