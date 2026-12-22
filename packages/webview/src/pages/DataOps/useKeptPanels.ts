import { useCallback, useEffect, useState } from 'react';
import { useLatestRef } from '../../hooks/useLatestRef';

/** Told by a panel whether an act of its own is under way on its org. */
export type ActReport = (underWay: boolean) => void;

/** The orgs a tab draws its panel for. */
export interface KeptPanels {
  /** Whether the tab draws the panel of `orgId`: the one on screen, and each kept out of sight. */
  draws: (orgId: string) => boolean;
  /** What the panel of `orgId` says of its act. */
  report: (orgId: string, underWay: boolean) => void;
}

/**
 * The panels of a tab kept out of sight while an act of theirs is under way —
 * an emptying, a delete, an erasure —, and until their tab has shown how it
 * ended.
 *
 * Another tab, or another org, picked meanwhile took the panel away, and with
 * it the Stop, the progress and the result: back on the tab, the form was
 * blank while the org was being emptied, and the answer had no one to read it.
 * Nothing is kept past the end once it was seen, so that a panel opened again
 * reads its org again.
 *
 * @param shownOrgId - The org whose panel is on screen, none under another tab.
 */
export function useKeptPanels(shownOrgId: string | undefined): KeptPanels {
  /** The orgs kept: true while the act runs, false once it ended unseen. */
  const [kept, setKept] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const report = useCallback((orgId: string, underWay: boolean) => {
    setKept((current) => {
      const known = current.get(orgId);
      // A panel that opens says it runs nothing: there is nothing to keep.
      if (known === underWay || (known === undefined && !underWay)) return current;
      return new Map(current).set(orgId, underWay);
    });
  }, []);

  const seen = shownOrgId !== undefined && kept.get(shownOrgId) === false;
  useEffect(() => {
    if (!seen || shownOrgId === undefined) return;
    setKept((current) => {
      const next = new Map(current);
      next.delete(shownOrgId);
      return next;
    });
  }, [seen, shownOrgId]);

  const draws = useCallback(
    (orgId: string) => orgId === shownOrgId || kept.has(orgId),
    [shownOrgId, kept],
  );
  return { draws, report };
}

/** Says to the page each time an act of the panel starts or ends. */
export function useActReport(underWay: boolean, onActChange: ActReport | undefined): void {
  const report = useLatestRef(onActChange);
  useEffect(() => {
    report.current?.(underWay);
  }, [underWay, report]);
}
