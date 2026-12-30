import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, expect, it, vi } from 'vitest';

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

  it('asks to accept them by name where the run anonymizes, which is refused for them otherwise', () => {
    const onAccept = vi.fn();
    const objects = [
      { objectName: 'Asset', piiFields: [], classificationUnread: true as const },
      { objectName: 'Contact', piiFields: [], classificationUnread: true as const },
    ];
    const { rerender } = render(
      <SyncPersonalFields objects={objects} accepting={{ accepted: ['Asset'], onAccept }} />,
    );

    expect(screen.getByTestId('pii-classification-held')).toHaveTextContent(
      'the fields of Asset, Contact in Setup, and this run anonymizes',
    );
    expect(screen.queryByTestId('pii-classification-unread')).not.toBeInTheDocument();
    const box = screen.getByRole('checkbox', {
      name: 'Write Asset, Contact all the same, such a field as the source holds it',
    });
    // One accepted of the two: the run is still refused for the other.
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/View Setup and Configuration permission/);
    fireEvent.click(box);
    expect(onAccept).toHaveBeenLastCalledWith(['Asset', 'Contact'], true);

    rerender(
      <SyncPersonalFields
        objects={objects}
        accepting={{ accepted: ['Contact', 'Asset'], onAccept }}
      />,
    );
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onAccept).toHaveBeenLastCalledWith(['Asset', 'Contact'], false);
  });

  it('asks nothing of a run that anonymizes when every classification was read', () => {
    render(
      <SyncPersonalFields
        objects={[{ objectName: 'Product2', piiFields: [] }]}
        accepting={{ accepted: [], onAccept: vi.fn() }}
      />,
    );

    expect(screen.queryByTestId('pii-classification-held')).not.toBeInTheDocument();
  });

  it('shows nothing when no personal field was found in objects it read whole', () => {
    const { container } = render(
      <SyncPersonalFields objects={[{ objectName: 'Product2', piiFields: [] }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
