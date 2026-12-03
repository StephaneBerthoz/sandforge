import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import '../../i18n';
import { ObjectSetEditor } from './ObjectSetEditor';
import type { ObjectSetEntry } from './ObjectSetEditor';

const entries: ObjectSetEntry[] = [
  {
    objectApiName: 'Account',
    operation: 'upsert',
    externalIdField: 'Id',
    batchSize: 200,
    where: '',
  },
  {
    objectApiName: 'Contact',
    operation: 'insert',
    externalIdField: '',
    batchSize: 200,
    where: 'IsActive = true',
  },
];

describe('ObjectSetEditor', () => {
  describe('matching on fields', () => {
    const keyed: ObjectSetEntry[] = [
      { ...entries[0], externalIdField: '', keyMode: 'fields', matchKey: 'ProductCode' },
      entries[1],
    ];

    it('offers an update or an upsert to match on fields, never an insert', () => {
      render(
        <ObjectSetEditor
          entries={keyed}
          availableObjects={[]}
          matchOnFields
          onAdd={vi.fn()}
          onRemove={vi.fn()}
          onChange={vi.fn()}
        />,
      );

      const mode = screen.getByTestId('match-mode-Account') as HTMLSelectElement;
      expect(mode.value).toBe('fields');
      expect([...mode.options].map((o) => o.textContent)).toEqual([
        'External ID',
        'Match on fields',
      ]);
      expect((screen.getByTestId('match-key-Account') as HTMLInputElement).value).toBe(
        'ProductCode',
      );
      expect(screen.getByLabelText('Fields to match on \u2014 Account')).toBeDefined();
      expect(screen.queryByTestId('match-mode-Contact')).toBeNull();
    });

    it('turns a row to its fields and back, and takes the fields as typed', () => {
      const onChange = vi.fn();
      render(
        <ObjectSetEditor
          entries={[{ ...entries[0], externalIdField: '' }]}
          availableObjects={[]}
          matchOnFields
          onAdd={vi.fn()}
          onRemove={vi.fn()}
          onChange={onChange}
        />,
      );

      fireEvent.change(screen.getByTestId('match-mode-Account'), { target: { value: 'fields' } });
      expect(onChange).toHaveBeenCalledWith(0, 'keyMode', 'fields');
    });

    it('offers nothing of it where the page does not carry a key of fields', () => {
      render(
        <ObjectSetEditor
          entries={keyed}
          availableObjects={[]}
          onAdd={vi.fn()}
          onRemove={vi.fn()}
          onChange={vi.fn()}
        />,
      );

      expect(screen.queryByTestId('match-mode-Account')).toBeNull();
      expect(screen.queryByTestId('match-key-Account')).toBeNull();
    });
  });

  it('should render the editor', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Account', 'Contact', 'Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('object-set-editor')).toBeDefined();
  });

  it('lists the objects the target takes none of, not selectable, and says why', () => {
    // Read from the source alone, an object the target user may not create
    // was offered, and every one of its records refused at the write.
    render(
      <ObjectSetEditor
        entries={[]}
        availableObjects={['Account']}
        unwritableObjects={[
          { objectApiName: 'Case', why: 'notCreateable' },
          { objectApiName: 'Invoice__c', why: 'notInTarget' },
        ]}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );

    const options = [...screen.getByTestId('add-object-row').querySelectorAll('option')];
    const option = (value: string) => options.find((o) => o.value === value);
    expect(option('Account')?.disabled).toBe(false);
    expect(option('Case')?.disabled).toBe(true);
    expect(option('Case')?.textContent).toBe('Case — may not be created in the target org');
    expect(option('Invoice__c')?.textContent).toBe('Invoice__c — not in the target org');
    expect(screen.getByTestId('unwritable-objects-note').textContent).toBe(
      'Not selectable: Case, Invoice__c. The target org has not these objects, or the user ' +
        'SandForge writes as may neither create nor edit their records there.',
    );
  });

  it('should show existing entries', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('object-entry-Account')).toBeDefined();
    expect(screen.getByTestId('object-entry-Contact')).toBeDefined();
  });

  it('should call onRemove when remove is clicked', () => {
    const onRemove = vi.fn();
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={onRemove}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('remove-obj-Account'));
    expect(onRemove).toHaveBeenCalledWith(0);
  });

  it('should show object count', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Object set (2)')).toBeDefined();
  });

  it('should show empty state when no entries', () => {
    render(
      <ObjectSetEditor
        entries={[]}
        availableObjects={['Account']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('No objects configured')).toBeDefined();
  });

  it('should show add object button', () => {
    render(
      <ObjectSetEditor
        entries={[]}
        availableObjects={['Account']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId('add-object-btn')).toBeDefined();
  });

  it('names each column above the rows, so a filled box still says what it holds', () => {
    // A bare "200" once typed, with its placeholder gone, said nothing of
    // being the batch size.
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent);
    expect(headers).toEqual([
      'Object',
      'Operation',
      'External ID',
      'Batch size',
      'WHERE clause',
      'Remove object',
    ]);
    // Each row's boxes sit in the column their header names.
    const row = screen.getByTestId('object-entry-Contact');
    const cells = Array.from(row.querySelectorAll('td'));
    expect(cells).toHaveLength(headers.length);
    expect(within(cells[3]).getByLabelText('Batch size — Contact')).toBeDefined();
    expect(within(cells[4]).getByLabelText('WHERE clause — Contact')).toBeDefined();
  });

  it('removes a row with a named trash icon rather than a bare red x', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    const remove = screen.getByTestId('remove-obj-Account');
    expect(remove.textContent).toBe('');
    expect(remove.getAttribute('title')).toBe('Remove object — Account');
    expect(within(remove).getByTestId('icon-trash')).toBeDefined();
  });

  it('offers no add row while there is no object to choose', () => {
    // Migration's picker was empty until an object was left out, beside a
    // button that could add nothing.
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Account', 'Contact']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('add-object-row')).toBeNull();
    expect(screen.queryByTestId('add-object-btn')).toBeNull();
  });

  it('says under a row what its object carries that the row does not show', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={[]}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
        rowDetail={(entry) => (entry.objectApiName === 'Account' ? '3 field mappings' : undefined)}
      />,
    );
    expect(screen.getByTestId('object-detail-Account').textContent).toBe('3 field mappings');
    expect(screen.queryByTestId('object-detail-Contact')).toBeNull();
  });

  it('should display object API names as badges', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
  });
});

/**
 * Every row repeats the same controls, so the editor announced a dozen
 * anonymous comboboxes and text boxes: unreadable row by row. Names are
 * qualified with the object API name and come from the locale bundles.
 */
describe('ObjectSetEditor accessible names', () => {
  function renderEditor(): void {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Account', 'Contact', 'Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
  }

  function accessibleName(el: HTMLElement): string {
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) return ariaLabel;
    const labelled = el.getAttribute('aria-labelledby');
    if (labelled) return document.getElementById(labelled)?.textContent ?? '';
    return el.id ? (document.querySelector(`label[for="${el.id}"]`)?.textContent ?? '') : '';
  }

  it('names every combobox', () => {
    renderEditor();
    const comboboxes = screen.getAllByRole('combobox');
    expect(comboboxes.length).toBe(3);
    for (const el of comboboxes) {
      expect(accessibleName(el)).not.toBe('');
    }
  });

  it('names every text box', () => {
    renderEditor();
    for (const el of screen.getAllByRole('textbox')) {
      expect(accessibleName(el)).not.toBe('');
    }
  });

  it('tells the operation selects of two rows apart', () => {
    renderEditor();
    expect(screen.getByLabelText('Operation — Account').tagName).toBe('SELECT');
    expect(screen.getByLabelText('Operation — Contact').tagName).toBe('SELECT');
  });

  it('names the row inputs after their object', () => {
    renderEditor();
    expect(screen.getByLabelText('External ID — Account')).toBeDefined();
    expect(screen.getByLabelText('Batch size — Account')).toBeDefined();
    expect(screen.getByLabelText('WHERE clause — Contact')).toBeDefined();
  });

  it('names each remove button after its object', () => {
    renderEditor();
    expect(screen.getByRole('button', { name: 'Remove object — Account' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Remove object — Contact' })).toBeDefined();
  });

  it('names the add-object select from its placeholder, which is not the button beside it', () => {
    renderEditor();
    expect(screen.getByLabelText('Choose an object…').tagName).toBe('SELECT');
    expect(screen.getByTestId('add-object-btn').textContent).toBe('Add object');
  });

  it('translates the WHERE clause placeholder instead of hardcoding English', () => {
    renderEditor();
    const whereInput = screen.getByLabelText('WHERE clause — Account') as HTMLInputElement;
    expect(whereInput.placeholder).toBe('WHERE clause');
    expect(whereInput.placeholder).not.toBe('undefined');
    expect(whereInput.placeholder).not.toBe('common.whereClause');
  });
  it('offers no delete: one row set to it deleted the target records holding the source ids', () => {
    render(
      <ObjectSetEditor
        entries={entries}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    const operation = screen.getByLabelText('Operation \u2014 Contact');
    const offered = [...operation.querySelectorAll('option')].map((o) => o.getAttribute('value'));
    expect(offered).toEqual(['insert', 'update', 'upsert']);
  });

  it('still shows delete on a row that came with it, from a saved configuration or an import', () => {
    render(
      <ObjectSetEditor
        entries={[{ ...entries[1], operation: 'delete' }]}
        availableObjects={['Lead']}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    const operation = screen.getByLabelText('Operation \u2014 Contact') as HTMLSelectElement;
    expect(operation.value).toBe('delete');
    expect([...operation.querySelectorAll('option')].map((o) => o.getAttribute('value'))).toEqual([
      'insert',
      'update',
      'upsert',
      'delete',
    ]);
  });
});
