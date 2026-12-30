import React from 'react';
import { useTranslation } from 'react-i18next';
import { objectReasonWords } from './dataOpsRefusal';

/** An object an inventory read, as far as its classification goes. */
interface ReadObject {
  objectApiName: string;
  status: string;
  classificationError?: string;
}

/** The objects one answer of the org left without their classification. */
export interface ClassificationRefusal {
  objects: string[];
  message: string;
}

/**
 * The objects whose classification the org refused to read, grouped by what
 * it answered: one line for each answer, however many objects it refused.
 */
export function classificationRefusals(objects: readonly ReadObject[]): ClassificationRefusal[] {
  const byMessage = new Map<string, string[]>();
  for (const { objectApiName, status, classificationError } of objects) {
    if (status !== 'scanned' || classificationError === undefined) continue;
    byMessage.set(classificationError, [
      ...(byMessage.get(classificationError) ?? []),
      objectApiName,
    ]);
  }
  return [...byMessage].map(([message, refused]) => ({ objects: refused, message }));
}

/** ListNotWhole props. */
export interface ListNotWholeProps {
  refusals: readonly ClassificationRefusal[];
  testId: string;
}

/**
 * The first line of a list of personal fields the org did not let be whole:
 * the objects it did not say the classification of, and why. A list that
 * said so under its fields, or not at all, was read as all there is.
 */
export const ListNotWhole: React.FC<ListNotWholeProps> = ({ refusals, testId }) => {
  const { t } = useTranslation();
  return (
    <>
      {refusals.map(({ objects, message }) => (
        <span key={message} className="block text-xs text-status-warning" data-testid={testId}>
          {t('dataops.inventory.notWhole', {
            objects: objects.join(', '),
            message: objectReasonWords(message, t),
          })}
        </span>
      ))}
    </>
  );
};
