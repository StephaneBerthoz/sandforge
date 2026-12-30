import React from 'react';
import { useTranslation } from 'react-i18next';
import type { RewindResult } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/** Props for {@link TypedSinceStop}. */
export interface TypedSinceStopProps {
  /** Per object, the records someone changed while the rewind was stopped. */
  typed: NonNullable<RewindResult['typedSinceStop']>;
  /** Whose result it is: a rewind's taken up, or its undo's. */
  act: 'rewind' | 'undo';
}

/**
 * That someone changed records a stopped rewind had given back before it was
 * taken up: a rewind says that what they typed is kept for its undo, an undo
 * that those records hold it again.
 */
export const TypedSinceStop: React.FC<TypedSinceStopProps> = ({ typed, act }) => {
  const { t } = useTranslation();
  if (typed.length === 0) return null;
  const objects = typed.map((o) => `${o.objectApiName} (${formatNumber(o.count)})`);
  return (
    <p data-testid="checkpoint-result-typed-since-stop">
      {t(`checkpoint.result.typedSinceStop.${act}`, { objects: listWords(objects, t) })}
    </p>
  );
};
