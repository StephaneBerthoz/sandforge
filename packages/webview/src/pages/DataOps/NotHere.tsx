import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/formatters';

/** NotHere component props. */
export interface NotHereProps {
  id?: string;
  /** Of a backup, the objects whose records are not on this host. */
  objects?: readonly string[];
  /** Of a set, the slices whose records are not on this host. */
  slices?: readonly number[];
  /** Whether none of its records is on this host. */
  nothing?: boolean;
  className?: string;
  'data-testid': string;
}

/**
 * What a backup or a set lists and this host does not hold. VS Code lists a
 * backup in the windows of every host it opens, and its records stay on the
 * one where it was taken: restored from another, it asked its question and
 * put back nothing. It names the window that can put them back, and never
 * says to delete it: they can be whole there.
 */
export const NotHere: React.FC<NotHereProps> = ({
  id,
  objects = [],
  slices = [],
  nothing = false,
  className = '',
  'data-testid': testId,
}) => {
  const { t } = useTranslation();
  if (objects.length === 0 && slices.length === 0) return null;
  return (
    <p
      {...(id !== undefined ? { id } : {})}
      className={`text-xs text-status-warning ${className}`.trim()}
      role="note"
      data-testid={testId}
    >
      {nothing
        ? t('dataops.notHere.all')
        : slices.length > 0
          ? t('dataops.notHere.slices', {
              count: slices.length,
              slices: slices.map((index) => formatNumber(index)).join(', '),
            })
          : t('dataops.notHere.some', { objects: objects.join(', ') })}
    </p>
  );
};
