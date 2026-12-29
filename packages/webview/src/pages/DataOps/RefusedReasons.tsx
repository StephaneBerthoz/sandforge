import React from 'react';
import type { RefusedRows } from '@sandforge/shared';
import { RecordErrorGroups } from '../../components/ui/RecordErrorGroups';

/** Props for {@link RefusedReasons}. */
export interface RefusedReasonsProps {
  /** The records the org refused of the run, by object. */
  refusals: readonly RefusedRows[];
  /** What every test id starts with. */
  testIdPrefix: string;
}

/**
 * Why the org refused the records of a run, object by object: each reason
 * once, with how many records it refused, one of them as the org worded it,
 * and what to do about it. The tab gave their number alone.
 */
export const RefusedReasons: React.FC<RefusedReasonsProps> = ({ refusals, testIdPrefix }) => (
  <>
    {refusals.map(({ objectApiName, records, groups }) => (
      <div key={objectApiName} className="flex flex-col gap-1">
        <p className="text-xs font-medium text-text-primary">{objectApiName}</p>
        <RecordErrorGroups
          objectApiName={objectApiName}
          errors={[]}
          groups={groups}
          recordsFailed={records}
          testIdPrefix={testIdPrefix}
        />
      </div>
    ))}
  </>
);
