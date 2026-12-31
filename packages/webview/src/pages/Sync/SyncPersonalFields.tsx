import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PIIScanResponse } from '@sandforge/shared';
import { orgClassificationLabel } from '@sandforge/shared';
import { Card, CardBody, CardHeader } from '../../components/ui/Card';
import { colon } from '../../i18n/typography';

/** The personal fields the scan found in one object of a sync's source. */
export type SyncPersonalFieldsOfObject = NonNullable<PIIScanResponse['payload']['results']>[number];

/**
 * What the review of a sync says of the personal data it reads: the personal
 * fields of each object, those the source org classifies in Setup said so
 * with their groups and level, and the objects whose classification the org
 * did not give, whose list may lack some. Nothing before the scan answers,
 * nor when it finds none in objects it read whole.
 *
 * A run that anonymizes is refused for those last ones, whose fields the org
 * alone classifies would go as read: the box that accepts them, by name, is
 * here with the access to give, before the run rather than after its refusal.
 */
export const SyncPersonalFields: React.FC<{
  objects: readonly SyncPersonalFieldsOfObject[];
  /** Of a run that anonymizes: the objects accepted without their classification, and what sets them. */
  accepting?: {
    accepted: readonly string[];
    onAccept: (objects: readonly string[], on: boolean) => void;
  };
}> = ({ objects, accepting }) => {
  const { t } = useTranslation();
  const heldId = React.useId();
  const found = objects.filter((o) => o.piiFields.length > 0);
  const unread = objects.filter((o) => o.classificationUnread).map((o) => o.objectName);
  return (
    <>
      {found.length > 0 && (
        <Card data-testid="pii-warnings">
          <CardHeader title={t('sync.piiWarningTitle')} />
          <CardBody>
            {found.map((object) => (
              <div key={object.objectName} className="text-xs mb-1">
                <span className="font-medium">{object.objectName}</span>
                {colon()}
                {object.piiFields
                  .map(({ fieldName, classification }) =>
                    classification
                      ? `${fieldName} (${t('sync.piiClassified', {
                          classes: orgClassificationLabel(classification),
                        })})`
                      : fieldName,
                  )
                  .join(', ')}
              </div>
            ))}
          </CardBody>
        </Card>
      )}
      {unread.length > 0 && accepting && (
        <div
          className="rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-text-primary flex flex-col gap-1.5"
          data-testid="pii-classification-held"
        >
          <p id={heldId}>{t('sync.piiClassificationHeld', { objects: unread.join(', ') })}</p>
          <label className="flex items-start gap-2 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={unread.every((name) => accepting.accepted.includes(name))}
              onChange={(e) => accepting.onAccept(unread, e.target.checked)}
              aria-describedby={heldId}
              className="mt-0.5"
              data-testid="pii-classification-accept"
            />
            <span>{t('sync.piiClassificationAccept', { objects: unread.join(', ') })}</span>
          </label>
        </div>
      )}
      {unread.length > 0 && !accepting && (
        <p className="text-xs text-status-warning" data-testid="pii-classification-unread">
          {t('sync.piiClassificationUnread', { objects: unread.join(', ') })}
        </p>
      )}
    </>
  );
};
