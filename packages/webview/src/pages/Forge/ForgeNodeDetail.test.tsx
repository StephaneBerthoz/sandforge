import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import i18n from '../../i18n';
import ja from '../../i18n/locales/ja.json';
import { ForgeNodeDetail } from './ForgeNodeDetail';
import type { ForgeGraphNode } from '../../stores/useForgeStore';

/** Factory to create a test node with sane defaults. */
function makeNode(overrides: Partial<ForgeGraphNode> = {}): ForgeGraphNode {
  return {
    objectApiName: 'Account',
    recordCount: 150,
    fieldCount: 25,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 0,
    estimatedSizeMB: 0,
    estimatedApiCalls: 0,
    batchStrategy: 'auto',
    ...overrides,
  };
}

describe('ForgeNodeDetail', () => {
  it('should render the node object name', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ objectApiName: 'Contact' })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    expect(screen.getByText('Contact')).toBeDefined();
  });

  it('should display the status badge', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ status: 'running' })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const badge = screen.getByTestId('node-status-badge');
    // In words: the badge printed the code itself, in every language.
    expect(badge.textContent).toBe('Running');
  });

  it('names the status in the language the panel is set to', async () => {
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    try {
      render(
        <ForgeNodeDetail
          node={makeNode({ status: 'skipped' })}
          onToggleIncluded={vi.fn()}
          onToggleAnonymize={vi.fn()}
        />,
      );
      expect(screen.getByTestId('node-status-badge').textContent).toBe(
        ja.forgeRun.nodeStatus.skipped,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should display record count', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ recordCount: 42 })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    expect(screen.getByTestId('node-record-count').textContent).toContain('42');
  });

  it('says a table whose count got no answer in time is not counted, kept in the run', () => {
    // Its placeholder zero read "0 records", an empty table.
    render(
      <ForgeNodeDetail
        node={makeNode({ recordCount: 0, recordCountUnknown: true })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );

    expect(screen.getByTestId('node-record-count').textContent).toBe('records not counted');
    expect(screen.getByTestId('node-not-counted').textContent).toBe(
      i18n.t('forgeRun.nodeCountTimedOutIn'),
    );
    expect(screen.queryByTestId('node-include-anyway')).toBeNull();
  });

  it('offers to include anyway a table the org refused to count, which discovery left out', () => {
    // It showed "Record count unavailable: …" and nothing to do about it.
    const onToggleIncluded = vi.fn();
    render(
      <ForgeNodeDetail
        node={makeNode({
          objectApiName: 'Vote',
          recordCount: 0,
          status: 'error',
          included: false,
          errors: ['Record count unavailable: MALFORMED_QUERY: Implementation restriction'],
        })}
        onToggleIncluded={onToggleIncluded}
        onToggleAnonymize={vi.fn()}
      />,
    );

    expect(screen.getByTestId('node-not-counted').textContent).toBe(
      i18n.t('forgeRun.nodeCountRefusedOut'),
    );
    fireEvent.click(screen.getByTestId('node-include-anyway'));
    expect(onToggleIncluded).toHaveBeenCalledTimes(1);
  });

  it('offers nothing to include of an object the org would not describe', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({
          recordCount: 0,
          fieldCount: 0,
          status: 'error',
          included: false,
          errors: ['Describe unavailable: INVALID_TYPE'],
        })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('node-include-anyway')).toBeNull();
    expect(screen.queryByTestId('node-not-counted')).toBeNull();
  });

  it('should display field count with Fields label, not Object', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ fieldCount: 25 })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const fieldCountEl = screen.getByTestId('node-field-count');
    expect(fieldCountEl.textContent).toBe('25 fields');
    expect(fieldCountEl.textContent).not.toContain('Object');
  });

  it('writes one record and one field in the singular', () => {
    // "1 Records · 1 Fields": the count and its noun were written apart.
    render(
      <ForgeNodeDetail
        node={makeNode({ recordCount: 1, fieldCount: 1 })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    expect(screen.getByTestId('node-record-count').textContent).toBe('1 record');
    expect(screen.getByTestId('node-field-count').textContent).toBe('1 field');
  });

  it('should show PII fields when present', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ piiFields: ['Email', 'Phone'] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const list = screen.getByTestId('pii-fields-list');
    expect(within(list).getByText('Email')).toBeDefined();
    expect(within(list).getByText('Phone')).toBeDefined();
  });

  it('should not show PII section when no PII fields', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ piiFields: [] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('pii-fields-list')).toBeNull();
  });

  it('should call onToggleAnonymize when checkbox is clicked', () => {
    const onToggle = vi.fn();
    render(
      <ForgeNodeDetail
        node={makeNode({ piiFields: ['Email'], anonymizeFields: [] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={onToggle}
      />,
    );
    const checkbox = screen.getByTestId('anonymize-toggle-Email');
    fireEvent.click(checkbox);
    expect(onToggle).toHaveBeenCalledWith('Email');
  });

  it('should call onToggleIncluded when include toggle is clicked', () => {
    const onToggle = vi.fn();
    render(
      <ForgeNodeDetail node={makeNode()} onToggleIncluded={onToggle} onToggleAnonymize={vi.fn()} />,
    );
    const toggle = screen.getByTestId('node-include-toggle');
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  /**
   * Whether a number is one of the fictional range written in the layout of
   * the one it replaces, as `ContactPointNeutralizer` writes it: every
   * character but a digit where it was, as many digits, and those of
   * +33 6 39 98 XX XX.
   */
  const inLayoutOf = (written: string, sample: string): boolean =>
    written.length === sample.length &&
    [...written].every(
      (char, at) =>
        /\d/.test(char) === /\d/.test(sample[at]) && (/\d/.test(char) || char === sample[at]),
    ) &&
    /^3363998\d{4}$/.test(written.replace(/\D/g, ''));

  /** What the preview says the run writes in one field: its sample, then what replaces it. */
  const previewOf = (field: string): string[] =>
    [...screen.getByTestId(`anonymization-preview-${field}`).querySelectorAll('td')].map(
      (cell) => cell.textContent ?? '',
    );

  it('shows what an anonymizing run writes: an address under .invalid, a number of the fictional range', () => {
    // It showed u***@***.com and +1-***-****, which no run writes.
    render(
      <ForgeNodeDetail
        node={makeNode({
          piiFields: ['Email', 'Phone', 'SSN'],
          anonymizeFields: ['Email', 'Phone', 'SSN'],
        })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        anonymize
      />,
    );

    expect(screen.getByTestId('anonymization-preview-title').textContent).toBe(
      'Anonymization Preview',
    );
    expect(previewOf('Email')).toEqual([
      'Email',
      'john.doe@acme.com',
      'alex.smith@example.invalid',
    ]);
    const [, sample, written] = previewOf('Phone');
    expect({ sample, written, inLayout: inLayoutOf(written, sample) }).toEqual({
      sample: '+33 1 23 45 67 89',
      written: '+33 6 39 98 12 34',
      inLayout: true,
    });
    expect(previewOf('SSN')[2]).toBe('[REDACTED]');
    expect(screen.getByTestId('anonymization-preview').textContent).not.toContain('***');
  });

  it('shows the emails and phone numbers every run neutralizes, with anonymization off', () => {
    // Nothing was shown with anonymization off, when every address and number
    // is changed all the same; a box ticked on a field anonymizes nothing then.
    render(
      <ForgeNodeDetail
        node={makeNode({
          piiFields: ['Email', 'MobilePhone', 'FirstName'],
          anonymizeFields: ['Email', 'FirstName'],
        })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );

    expect(screen.getByTestId('anonymization-preview-title').textContent).toBe(
      'Emails and phone numbers, as the run writes them',
    );
    expect(previewOf('Email')).toEqual(['Email', 'john.doe@acme.com', 'john.doe@acme.com.invalid']);
    expect(inLayoutOf(previewOf('MobilePhone')[2], previewOf('MobilePhone')[1])).toBe(true);
    // A name is written as the source holds it when the run does not anonymize.
    expect(screen.queryByTestId('anonymization-preview-FirstName')).toBeNull();
  });

  it('shows a phone and an email address named in another language as the run writes them', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({
          piiFields: ['Telefono__c', 'Handynummer__c', 'Correo__c'],
        })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );

    for (const name of ['Telefono__c', 'Handynummer__c']) {
      expect(inLayoutOf(previewOf(name)[2], previewOf(name)[1]), name).toBe(true);
    }
    expect(previewOf('Correo__c')[2]).toBe('john.doe@acme.com.invalid');
  });

  it('neutralizes a phone number an anonymizing run leaves unselected', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ piiFields: ['FirstName', 'HomePhone'], anonymizeFields: ['FirstName'] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        anonymize
      />,
    );

    expect(previewOf('FirstName')).toEqual(['FirstName', 'John', 'Alex']);
    expect(inLayoutOf(previewOf('HomePhone')[2], previewOf('HomePhone')[1])).toBe(true);
  });

  it('says no phone held as a number neutralized, which only a text is, and shows it as the number a run writes', () => {
    const node = makeNode({
      piiFields: ['Phone', 'Mobile__c'],
      piiFieldFacts: { Phone: { type: 'phone' }, Mobile__c: { type: 'double', precision: 18 } },
      anonymizeFields: ['Mobile__c'],
    });
    const { rerender } = render(
      <ForgeNodeDetail node={node} onToggleIncluded={vi.fn()} onToggleAnonymize={vi.fn()} />,
    );
    expect(previewOf('Phone')[2]).toBe('+33 6 39 98 12 34');
    expect(screen.queryByTestId('anonymization-preview-Mobile__c')).toBeNull();

    rerender(
      <ForgeNodeDetail
        node={node}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        anonymize
        everything
      />,
    );
    expect(previewOf('Mobile__c')).toEqual(['Mobile__c', '33612345678', '33639981234']);
  });

  it("shows a person's number as another number that fits its field, and what the run empties as empty", () => {
    const whole = (digits: number) => ({ type: 'double', precision: digits, scale: 0 });
    const facts = {
      Mobile__c: whole(9),
      Phone__c: whole(8),
      Telephone__c: { ...whole(8), required: true as const },
      NIR__c: whole(15),
      Card_Number__c: whole(8),
      Sales_Mobile__c: whole(18),
      SSN__c: { ...whole(9), required: true as const },
    };
    const node = makeNode({
      piiFields: Object.keys(facts),
      piiFieldFacts: facts,
      anonymizeFields: Object.keys(facts),
    });
    const { rerender } = render(
      <ForgeNodeDetail
        node={node}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        anonymize
        everything
      />,
    );
    const written = (field: string) => previewOf(field).slice(1);
    expect(written('Mobile__c')).toEqual(['612345678', '639981234']);
    for (const [field, digits] of [
      ['NIR__c', 10],
      ['Card_Number__c', 8],
      ['SSN__c', 9],
      ['Telephone__c', 8],
    ] as const) {
      const [before, after] = written(field);
      expect(after, field).toMatch(new RegExp(`^[1-9]\\d{${digits - 1}}$`));
      expect(before, field).toHaveLength(digits);
      expect(after, field).not.toBe(before);
    }
    // No room for a number to dial, and a name that gives it to no one's.
    expect(written('Phone__c')[1]).toBe('(empty)');
    expect(written('Sales_Mobile__c')[1]).toBe('(empty)');

    // The other mode writes no number over one: it empties it, or writes the
    // 0 a required field takes.
    rerender(
      <ForgeNodeDetail
        node={node}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        anonymize
      />,
    );
    expect(written('Mobile__c')[1]).toBe('(empty)');
    expect(written('NIR__c')[1]).toBe('(empty)');
    expect(written('SSN__c')[1]).toBe('0');
  });

  it('shows no preview of the fields the run writes as the source holds them', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ piiFields: ['Email', 'FirstName'], anonymizeFields: ['Email'] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
        keepContactPoints
      />,
    );
    expect(screen.queryByTestId('anonymization-preview')).toBeNull();
  });

  it('should show errors when present', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const list = screen.getByTestId('node-errors-list');
    expect(list).toBeDefined();
    expect(screen.getByText('FIELD_CUSTOM_VALIDATION_EXCEPTION')).toBeDefined();
  });

  it('should not show errors section when errors array is empty', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ errors: [] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('node-errors-list')).toBeNull();
  });

  /* ---- Legible on light themes too: theme tokens, not fixed light shades ---- */
  it('writes the skipped status badge in the editor foreground', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ status: 'skipped' })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const badge = screen.getByTestId('node-status-badge');
    expect(badge.className).toContain('text-text-primary');
    expect(badge.className).not.toMatch(/\btext-gray-\d+\b/);
  });

  it('writes the status of a node a cancel stopped in the warning token', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ status: 'stopped' })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const badge = screen.getByTestId('node-status-badge');
    expect(badge.textContent).toBe('Stopped');
    expect(badge.className).toContain('text-status-warning');
  });

  it('writes each error in the error token', () => {
    render(
      <ForgeNodeDetail
        node={makeNode({ errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION'] })}
        onToggleIncluded={vi.fn()}
        onToggleAnonymize={vi.fn()}
      />,
    );
    const item = screen.getByText('FIELD_CUSTOM_VALIDATION_EXCEPTION').closest('li');
    expect(item?.className).toContain('text-status-error');
    expect(item?.className).not.toMatch(/\btext-red-\d+\b/);
  });
});
