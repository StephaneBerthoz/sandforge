import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PIIScanResponse } from '@sandforge/shared';
import { orgClassificationLabel } from '@sandforge/shared';
import { Card, CardBody, CardHeader } from '../../components/ui/Card';

/** The personal fields the scan found in one object of a sync's source. */
export type SyncPersonalFieldsOfObject = NonNullable<PIIScanResponse['payload']['results']>[number];

/**
 * What the review of a sync says of the personal data it reads: the personal
 * fields of each object, those the source org classifies in Setup said so
 * with their groups and level, and the objects whose classification the org
 * did not give, whose list may lack some. Nothing before the scan answers,
 * nor when it finds none in objects it read whole.
 */
export const SyncPersonalFields: React.FC<{
  objects: readonly SyncPersonalFieldsOfObject[];
}> = ({ objects }) => {
  const { t } = useTranslation();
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
                {': '}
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
      {unread.length > 0 && (
        <p className="text-xs text-status-warning" data-testid="pii-classification-unread">
          {t('sync.piiClassificationUnread', { objects: unread.join(', ') })}
        </p>
      )}
    </>
  );
};
