import React from 'react';
import type { UIConflict } from '@sandforge/shared';

/** Props for {@link ConflictRecord}. */
export interface ConflictRecordProps {
  conflict: Pick<UIConflict, 'recordId' | 'recordName'>;
}

/** The record a held change bears on: what the target calls it, and its Id. */
export const ConflictRecord: React.FC<ConflictRecordProps> = ({ conflict }) => (
  <span className="inline-flex items-baseline gap-1.5" data-testid="conflict-record">
    {conflict.recordName !== undefined && <span className="text-xs">{conflict.recordName}</span>}
    <span className="font-mono text-[10px]">{conflict.recordId}</span>
  </span>
);
