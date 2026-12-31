import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ForgeFieldsLeftOut, HeldInKeys, TextsCut } from '@sandforge/shared';
import { HeldInKeysResult } from '../../../components/ui/HeldInKeysResult';
import { TextsCutResult } from '../../../components/ui/TextsCutResult';
import { encryptedLeftOutText } from '../../../utils/encryptedLeftOut';

/** What {@link RunFieldsKept} says. */
export interface RunFieldsKeptProps {
  /** Of a run that anonymized everything, the keys it wrote as read that hold personal data. */
  heldInKeys?: HeldInKeys;
  /** Of the same run, the texts it cut to the length their field takes. */
  textsCut?: TextsCut;
  /** The encrypted fields the source showed its user masked, left out of every record. */
  encryptedLeftOut?: readonly ForgeFieldsLeftOut[];
}

/**
 * The fields a run did not write as its framework, or the source, would have
 * them: the keys left as read, the texts cut to the length of their field, and
 * the encrypted fields left out rather than copied as masks. Names of fields
 * and counts: no value.
 */
export const RunFieldsKept: React.FC<RunFieldsKeptProps> = ({
  heldInKeys,
  textsCut,
  encryptedLeftOut = [],
}) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 px-4 py-2 border-b border-(--sf-border)">
      {heldInKeys && <HeldInKeysResult held={heldInKeys} />}
      {textsCut && <TextsCutResult cut={textsCut} />}
      {encryptedLeftOut.length > 0 && (
        <ul
          className="flex flex-col gap-0.5 text-xs text-status-warning"
          data-testid="control-encrypted-left-out"
        >
          {encryptedLeftOut.map(({ objectApiName, fields, encryptedUnread }) => (
            <li key={objectApiName} className="wrap-anywhere">
              {encryptedLeftOutText(
                t,
                fields.map((field) => `${objectApiName}.${field}`),
                encryptedUnread,
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
