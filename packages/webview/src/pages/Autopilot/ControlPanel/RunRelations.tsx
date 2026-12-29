import React from 'react';
import type { ForgeDirectRelations as DirectRelationsSaid } from '@sandforge/shared';
import { LinkedWithoutLines } from '../../../components/ui/LinkedWithoutLines';
import type { LinkedWithoutLinesProps } from '../../../components/ui/LinkedWithoutLines';
import { ForgeDirectRelations } from '../../Forge/ForgeDirectRelations';

/** Props for {@link RunRelations}. */
export interface RunRelationsProps {
  /** What the run gave the relations of contacts with their own accounts; absent when it linked none. */
  directRelations?: DirectRelationsSaid;
  /** The fields the run linked records without. */
  linkedWithout: LinkedWithoutLinesProps['left'];
}

/**
 * The records a run linked rather than wrote: what it gave them, and what
 * the target refused of it. It is on no node of the graph, their records
 * being in.
 */
export const RunRelations: React.FC<RunRelationsProps> = ({ directRelations, linkedWithout }) => (
  <>
    <ForgeDirectRelations said={directRelations} />
    {linkedWithout.length > 0 && (
      <div className="px-4 py-2 border-b border-(--sf-border)">
        <LinkedWithoutLines left={linkedWithout} />
      </div>
    )}
  </>
);
