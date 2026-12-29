import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeFieldsLeftOut } from '@sandforge/shared';
import { encryptedLeftOutText } from '../../utils/encryptedLeftOut';

/**
 * The encrypted fields the source showed its user masked, by object: the run
 * left them out of every record rather than copy the masks, and says so.
 */
export const FieldsReadMasked: React.FC<{ leftOut?: readonly ForgeFieldsLeftOut[] }> = ({
  leftOut = [],
}) => {
  const { t } = useTranslation();
  if (leftOut.length === 0) return null;
  return (
    <ul
      className="flex flex-col gap-0.5 px-4 py-2 text-xs text-status-warning border-b border-(--sf-border)"
      data-testid="control-encrypted-left-out"
    >
      {leftOut.map(({ objectApiName, fields, encryptedUnread }) => (
        <li key={objectApiName} className="wrap-anywhere">
          {encryptedLeftOutText(
            t,
            fields.map((field) => `${objectApiName}.${field}`),
            encryptedUnread,
          )}
        </li>
      ))}
    </ul>
  );
};
