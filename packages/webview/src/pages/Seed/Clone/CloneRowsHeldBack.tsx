import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CloneExecutionResult,
  CloneObjectResult,
  CloneUnwrittenParent,
} from '@sandforge/shared';
import { RecordErrorGroups } from '../../../components/ui/RecordErrorGroups';

/** Translates a key in the interface language. */
type Translate = (key: string, options?: Record<string, unknown>) => string;

/** One record's line in the errors table of its object: whose it was, by the lookup and the id. */
export function heldBackRowText(t: Translate, parent: CloneUnwrittenParent): string {
  return t('seed.clone.results.heldBack.row', {
    object: parent.objectApiName,
    field: parent.field,
    id: parent.sourceId,
  });
}

/** The records of one object held back for one lookup, for one reason. */
interface HeldGroup {
  readonly parent: CloneUnwrittenParent;
  readonly parents: Map<string, CloneUnwrittenParent>;
  count: number;
}

/** Props for the CloneRowsHeldBack section. */
export interface CloneRowsHeldBackProps {
  result: CloneExecutionResult;
  /** The object whose records were held back: one of `result`'s. */
  objectResult: CloneObjectResult;
}

/**
 * The records of an object a copy did not send because the one each belongs to
 * did not go in: how many, whose they were, what to do, and one click away
 * what the target said of the record refused, down to the first of the line.
 */
export const CloneRowsHeldBack: React.FC<CloneRowsHeldBackProps> = ({ result, objectResult }) => {
  const { t } = useTranslation();
  const groups = useMemo(() => {
    const found = new Map<string, HeldGroup>();
    for (const { parent } of objectResult.errors) {
      if (!parent) continue;
      const key = `${parent.objectApiName} ${parent.field} ${parent.why}`;
      const group = found.get(key) ?? { parent, parents: new Map(), count: 0 };
      group.count++;
      group.parents.set(parent.sourceId, parent);
      found.set(key, group);
    }
    return [...found.values()].sort((a, b) => b.count - a.count);
  }, [objectResult.errors]);
  /** Per object, what each record that did not go in was refused for, by its source id. */
  const errorsOf = useMemo(
    () =>
      new Map(
        result.objectResults.map(({ objectApiName, errors }) => [
          objectApiName,
          new Map(errors.map((error) => [error.sourceId, error])),
        ]),
      ),
    [result.objectResults],
  );
  if (groups.length === 0) return null;

  /** What refused a record, or the one it belongs to, and so on up: its object and why. */
  const firstRefused = (
    parent: CloneUnwrittenParent,
  ): { objectApiName: string; message: string } | undefined => {
    let at = parent;
    // A record held back belongs to one of an object written before its own.
    for (let up = 0; up <= result.objectResults.length; up++) {
      const ofObject = errorsOf.get(at.objectApiName);
      // An object refused or not read whole says so once, not of each record;
      // of a record left out for another reason, that one is another's.
      const saidOnce = at.why === 'refused' || at.why === 'unread';
      const error =
        ofObject?.get(at.sourceId) ?? (saidOnce ? ofObject?.values().next().value : undefined);
      if (!error) return undefined;
      if (!error.parent) return { objectApiName: at.objectApiName, message: error.message };
      if (error.parent.why === 'outside') {
        return { objectApiName: at.objectApiName, message: heldBackRowText(t, error.parent) };
      }
      at = error.parent;
    }
    return undefined;
  };

  return (
    <div
      className="flex flex-col gap-1 text-xs"
      data-testid={`clone-result-held-${objectResult.objectApiName}`}
    >
      {groups.map(({ parent, parents, count }) => {
        const { objectApiName: object, field, why } = parent;
        const reasons = new Map<string, string[]>();
        for (const each of parents.values()) {
          const refused = firstRefused(each);
          if (!refused) continue;
          reasons.set(refused.objectApiName, [
            ...(reasons.get(refused.objectApiName) ?? []),
            refused.message,
          ]);
        }
        return (
          <div key={`${object}.${field}.${why}`} className="flex flex-col gap-0.5">
            <p className="text-status-error">
              {t(`seed.clone.results.heldBack.${why}`, { count, object, field })}
            </p>
            <p className="ml-3 text-(--sf-text-primary)">
              {t(`seed.clone.results.heldBack.${why}Action`, {
                object,
                remove: t('runRemoval.sync.remove'),
              })}
            </p>
            {[...reasons].map(([refusedObject, messages]) => (
              <details
                key={refusedObject}
                className="ml-3"
                data-testid={`clone-result-held-why-${objectResult.objectApiName}-${refusedObject}`}
              >
                <summary className="cursor-pointer text-(--sf-text-primary)">
                  {t('seed.clone.results.heldBack.why', {
                    count: messages.length,
                    object: refusedObject,
                  })}
                </summary>
                <RecordErrorGroups
                  objectApiName={refusedObject}
                  errors={messages}
                  testIdPrefix={`clone-result-held-${objectResult.objectApiName}`}
                />
              </details>
            ))}
          </div>
        );
      })}
    </div>
  );
};
