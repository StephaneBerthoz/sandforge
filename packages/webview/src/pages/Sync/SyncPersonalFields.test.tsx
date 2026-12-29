import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it } from 'vitest';

import '../../i18n';
import { SyncPersonalFields } from './SyncPersonalFields';

const GDPR = {
  complianceGroups: ['GDPR'],
  sensitivityLevel: 'Confidential',
  classification: 'PII' as const,
};

describe('SyncPersonalFields', () => {
  it('names the personal fields of each object, those the org classifies said so', () => {
    render(
      <SyncPersonalFields
        objects={[
          {
            objectName: 'Contact',
            piiFields: [
              { fieldName: 'Email', piiType: 'PII', confidence: 0.95 },
              { fieldName: 'Ref_9__c', piiType: 'PII', confidence: 1, classification: GDPR },
            ],
          },
          { objectName: 'Product2', piiFields: [] },
        ]}
      />,
    );

    const card = screen.getByTestId('pii-warnings');
    expect(card).toHaveTextContent(
      'Contact: Email, Ref_9__c (classified by the org: GDPR · Confidential)',
    );
    expect(card).not.toHaveTextContent('Product2');
    expect(screen.queryByTestId('pii-classification-unread')).not.toBeInTheDocument();
  });

  it('says the objects whose classification the org did not give, with or without a personal field', () => {
    render(
      <SyncPersonalFields
        objects={[
          { objectName: 'Asset', piiFields: [], classificationUnread: true },
          {
            objectName: 'Contact',
            piiFields: [{ fieldName: 'Email', piiType: 'PII', confidence: 0.95 }],
            classificationUnread: true,
          },
        ]}
      />,
    );

    expect(screen.getByTestId('pii-warnings')).toHaveTextContent('Contact: Email');
    expect(screen.getByTestId('pii-classification-unread')).toHaveTextContent('Asset, Contact');
  });

  it('shows nothing when no personal field was found in objects it read whole', () => {
    const { container } = render(
      <SyncPersonalFields objects={[{ objectName: 'Product2', piiFields: [] }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
