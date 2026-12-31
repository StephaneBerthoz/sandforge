import React, { memo, useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronUp, ChevronDown } from 'lucide-react';
import type { ForgeNodeStatus } from '@sandforge/shared';
import { cn } from '../../theme';
import { collator, formatNumber } from '../../utils/formatters';
import type { ForgeGraphNode, ForgeGraph } from '../../stores/useForgeStore';

/** Sortable column fields for the table. */
type SortField = 'objectApiName' | 'recordCount' | 'fieldCount' | 'status';

/** Sort direction. */
type SortDirection = 'asc' | 'desc';

/**
 * Status badge colors, one per node status. Keyed by strings, the map held
 * `failed` and `queued`, which no node has, and no `error`: a node that
 * failed took the idle style. A status added to the union is a compile error
 * here until it has its colors. The execution's table takes the same.
 */
export const statusColors: Record<ForgeNodeStatus, string> = {
  idle: 'bg-[color-mix(in_srgb,var(--sf-text-secondary)_10%,transparent)] text-text-primary',
  scanning: 'bg-status-info/10 text-status-info',
  running: 'bg-status-info/10 text-status-info',
  done: 'bg-status-success/10 text-status-success',
  error: 'bg-status-error/10 text-status-error',
  skipped: 'bg-[color-mix(in_srgb,var(--sf-text-secondary)_10%,transparent)] text-text-primary',
  stopped: 'bg-status-warning/10 text-status-warning',
};

/**
 * Props for the ForgeTableView component.
 */
export interface ForgeTableViewProps {
  /** The full forge graph containing nodes to display. */
  graph: ForgeGraph;
  /** Currently selected node name, if any. */
  selectedNodeName?: string | null;
  /**
   * Callback when an object's name is clicked (selects the node). Without
   * one, as on Review, which has no detail to show, the name is plain text.
   */
  onNodeClick?: (objectName: string) => void;
  /**
   * Callback to toggle a node's included state. Pass a stable function, such
   * as the store's action: a row is drawn again when its callbacks change.
   */
  onToggleIncluded: (objectName: string) => void;
  /** Search query to filter rows. */
  searchQuery?: string;
  /** Additional CSS classes. */
  className?: string;
}

/** Props for one row of the table. */
interface ForgeTableRowProps {
  /** The object the row is about. */
  node: ForgeGraphNode;
  /** Whether its detail is the one shown beside the table. */
  selected: boolean;
  onNodeClick?: (objectName: string) => void;
  onToggleIncluded: (objectName: string) => void;
}

/**
 * One object of the graph. Drawn again only when its node, its selection or
 * its callbacks change: the store gives the node a checkbox changed a new
 * value and keeps every other node as it was, so a box ticked in a table of
 * hundreds of objects draws its own row again, not the others.
 */
const ForgeTableRow = memo(function ForgeTableRow({
  node,
  selected,
  onNodeClick,
  onToggleIncluded,
}: ForgeTableRowProps) {
  const { t } = useTranslation();
  return (
    <tr
      data-testid="forge-table-row"
      className={cn(
        'border-b border-subtle transition-colors hover:bg-surface-2',
        // An opaque surface, so each status badge's tint is the only one under it.
        selected && 'bg-surface-2 border-l-2 border-forge',
      )}
    >
      <td className="px-3 py-2">
        <input
          type="checkbox"
          data-testid={`forge-table-include-${node.objectApiName}`}
          // No header names this column: the row's object is the only
          // thing that names this box.
          aria-label={t('a11y.includeObject', { object: node.objectApiName })}
          checked={node.included}
          onChange={() => onToggleIncluded(node.objectApiName)}
          className="accent-forge"
        />
      </td>
      {/* Selection hangs off the object name rather than the whole row:
          a keyboard user already tabs through the row's checkbox, so a
          focusable `<tr>` on top of it would be a second stop for the
          same record. With nothing to select, the name is text. */}
      <td className="px-3 py-2 font-medium text-text-primary">
        {onNodeClick ? (
          <button
            type="button"
            data-testid={`forge-table-select-${node.objectApiName}`}
            className="w-full cursor-pointer text-left"
            onClick={() => onNodeClick(node.objectApiName)}
          >
            {node.objectApiName}
          </button>
        ) : (
          node.objectApiName
        )}
      </td>
      <td className="px-3 py-2 text-text-secondary">{formatNumber(node.recordCount)}</td>
      <td className="px-3 py-2 text-text-secondary">{formatNumber(node.fieldCount)}</td>
      <td className="px-3 py-2">
        {/* In words: the column printed the code — "done", "error" —
            in every language. */}
        <span
          data-testid={`forge-table-status-${node.objectApiName}`}
          className={cn(
            'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
            statusColors[node.status],
          )}
        >
          {t(`forgeRun.nodeStatus.${node.status}`)}
        </span>
      </td>
      <td className="px-3 py-2 text-text-secondary">
        {node.piiFields.length > 0 ? formatNumber(node.piiFields.length) : '-'}
      </td>
    </tr>
  );
});

/**
 * Table view of forge graph nodes with sortable columns and include toggles.
 * Provides an alternative to the LiveGraph for scanning large numbers of objects,
 * on discovery and on Review. Given the same props, it is not drawn again: a
 * Review answered by the extension — its plan, its metadata diff — leaves it
 * as it is.
 *
 * Virtualization note (audit cycle 2): intentionally NOT virtualized with the
 * existing primitives. `DataTable enableVirtualization` is a different
 * component API — migrating would change every selector (`forge-table-view`,
 * `forge-table-sort-*`, `forge-table-row`, `forge-table-include-*`) and the
 * sort/search behavior contract pinned by ForgeTableView.test.tsx. `VirtualList`
 * renders div-based role=list/listitem rows, which would drop the semantic
 * `<table>` + sticky `<thead>` (roles/column-header association) and break
 * header/body column alignment without fixed widths (visual change). Revisit
 * with a table-aware virtualizer (padding-row technique) if node counts in
 * the thousands prove to be a real perf issue.
 */
export const ForgeTableView = memo(function ForgeTableView({
  graph,
  selectedNodeName = null,
  onNodeClick,
  onToggleIncluded,
  searchQuery = '',
  className,
}: ForgeTableViewProps) {
  const { t } = useTranslation();
  const [sortField, setSortField] = useState<SortField>('objectApiName');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  /** Toggle sort on a column header click. */
  const handleSort = useCallback(
    (field: SortField) => {
      if (sortField === field) {
        setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortField(field);
        setSortDirection('asc');
      }
    },
    [sortField],
  );

  /** Filtered and sorted nodes. */
  const sortedNodes = useMemo(() => {
    const query = searchQuery.toLowerCase();
    const filtered = query
      ? graph.nodes.filter((n) => n.objectApiName.toLowerCase().includes(query))
      : graph.nodes;

    // A status sorts by the word the column shows, in the panel's language:
    // by its code, "Échoué" sorted where "error" did.
    const valueOf = (node: ForgeGraphNode): string | number =>
      sortField === 'status' ? t(`forgeRun.nodeStatus.${node.status}`) : node[sortField];
    const { compare } = collator();
    return [...filtered].sort((a, b) => {
      const aVal = valueOf(a);
      const bVal = valueOf(b);
      const cmp =
        typeof aVal === 'string'
          ? compare(aVal, bVal as string)
          : (aVal as number) - (bVal as number);
      return sortDirection === 'asc' ? cmp : -cmp;
    });
  }, [graph.nodes, searchQuery, sortField, sortDirection, t]);

  /** Render a sort indicator for a column header. */
  const renderSortIndicator = (field: SortField): React.ReactNode => {
    if (sortField !== field) return null;
    return sortDirection === 'asc' ? (
      <ChevronUp size={12} className="inline ml-0.5" />
    ) : (
      <ChevronDown size={12} className="inline ml-0.5" />
    );
  };

  /**
   * Render a sortable column header. The trigger is a real button — a click
   * handler on the `<th>` alone is unreachable by keyboard — while `aria-sort`
   * stays on the `<th>`, the only element screen readers read it from.
   */
  const renderHeader = (field: SortField, label: string): React.ReactNode => (
    <th
      className="select-none px-3 py-2 text-left text-xs font-medium text-text-secondary"
      aria-sort={
        sortField === field ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined
      }
    >
      <button
        type="button"
        data-testid={`forge-table-sort-${field}`}
        className="inline-flex w-full cursor-pointer items-center gap-1 text-left hover:text-text-primary"
        onClick={() => handleSort(field)}
      >
        {label}
        {renderSortIndicator(field)}
      </button>
    </th>
  );

  if (sortedNodes.length === 0 && searchQuery) {
    return (
      <div
        data-testid="forge-table-view"
        className={cn(
          'flex items-center justify-center p-8 text-sm text-text-secondary',
          className,
        )}
      >
        {t('forgeRun.noMatchingNodes')}
      </div>
    );
  }

  return (
    <div data-testid="forge-table-view" className={cn('overflow-auto', className)}>
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-surface-1 border-b border-subtle">
          <tr>
            <th className="w-8 px-3 py-2" />
            {renderHeader('objectApiName', t('forgeRun.object'))}
            {renderHeader('recordCount', t('forgeRun.records'))}
            {renderHeader('fieldCount', t('forge.fields'))}
            {renderHeader('status', t('forgeRun.status'))}
            <th className="px-3 py-2 text-left text-xs font-medium text-text-secondary">
              {t('forge.personalFields')}
            </th>
          </tr>
        </thead>
        <tbody>
          {sortedNodes.map((node: ForgeGraphNode) => (
            <ForgeTableRow
              key={node.objectApiName}
              node={node}
              selected={selectedNodeName === node.objectApiName}
              onNodeClick={onNodeClick}
              onToggleIncluded={onToggleIncluded}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
});
