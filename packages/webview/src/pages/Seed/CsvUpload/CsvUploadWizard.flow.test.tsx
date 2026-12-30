import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import '../../../i18n';
import { useOrgStore } from '../../../stores/useOrgStore';
import { developerOrg } from '../../Checkpoint/testing/checkpointFixtures';
import { keyboardOn, pressFromTheKeyboard } from '../../../test/keyboardFocus';

/*
 * The import from the first step to the last, with the parser and the bridge
 * hooks of the product: the file is read as a person drops it, and the
 * extension answers each request it is sent.
 */

const sentMessages = vi.hoisted((): Array<Record<string, unknown>> => []);
vi.mock('../../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (envelope: { payload: Record<string, unknown> }) => {
      sentMessages.push(envelope.payload);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

import { CsvUploadWizard } from './CsvUploadWizard';

/** The requests of one type, in the order they were sent. */
function sent(type: string): Array<{ id: string; payload: Record<string, unknown> }> {
  return sentMessages.filter((message) => message.type === type) as never;
}

/** Answer the last request of a type, as the extension does, or on its error channel. */
async function answer(
  type: string,
  payload: unknown,
  answerType = `${type}:response`,
): Promise<void> {
  await waitFor(() => expect(sent(type).length).toBeGreaterThan(0));
  const request = sent(type).at(-1);
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `re-${request?.id}`,
          type: answerType,
          timestamp: 1,
          correlationId: request?.id,
          payload,
        },
      }),
    );
  });
}

/** One field as `seed:describe-object` answers it. */
function field(fieldApiName: string, type = 'string', length = 80) {
  return {
    fieldApiName,
    label: fieldApiName,
    type,
    required: false,
    picklistValues: [],
    referenceTo: [],
    length,
    integerDigits: 0,
  };
}

const next = () => screen.getByTestId('csv-next-button') as HTMLButtonElement;

async function pickOrg(id = 'org-dev'): Promise<void> {
  fireEvent.change(screen.getByTestId('csv-org-selector'), { target: { value: id } });
  await answer('seed:describe-global', {
    objects: [
      { apiName: 'Account', label: 'Account' },
      { apiName: 'Contact', label: 'Contact' },
    ],
  });
}

async function pickObject(apiName: string, fields: unknown[]): Promise<void> {
  fireEvent.change(await screen.findByTestId('csv-object-selector'), {
    target: { value: apiName },
  });
  await answer('seed:describe-object', { objectApiName: apiName, objectLabel: apiName, fields });
}

/** Choose a file, and wait for its preview to show `shows`. */
async function pickFile(content: BlobPart, shows: string | RegExp): Promise<void> {
  fireEvent.change(screen.getByTestId('file-input'), {
    target: { files: [new File([content], 'export.csv', { type: 'text/csv' })] },
  });
  await screen.findByText(shows);
}

/** Map a column to a field, or to none with ''. */
function mapColumn(header: string, apiName: string): void {
  const box = screen.getByTestId(`mapping-select-${header}`);
  fireEvent.change(box, { target: { value: apiName } });
  fireEvent.blur(box);
}

const mappedTo = (header: string) =>
  (screen.getByTestId(`mapping-select-${header}`) as HTMLInputElement).value;

beforeEach(() => {
  sentMessages.length = 0;
  useOrgStore.setState({ orgs: [developerOrg(), developerOrg({ id: 'org-two', alias: 'two' })] });
});

describe('CsvUploadWizard, from the file to the import', () => {
  it('maps the columns when the object is chosen first and the file second, the order of the page', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('Industry')]);
    await pickFile('Name,Industry\nAcme,Energy\n', 'Acme');
    fireEvent.click(next());

    expect(mappedTo('Name')).toBe('Name');
    expect(mappedTo('Industry')).toBe('Industry');
    expect(next().disabled).toBe(false);
  });

  it('maps the columns of a second file in place of those of the first', async () => {
    // Its rows were sent empty, under the headers of the file it replaced.
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('LastName\nDoe\n', 'Doe');
    await pickObject('Contact', [field('LastName'), field('Title')]);
    await pickFile('Title\nCEO\n', 'CEO');
    fireEvent.click(next());
    fireEvent.click(next());

    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(1));
    expect(sent('seed:csv:validate')[0].payload).toMatchObject({
      records: [{ Title: 'CEO' }],
      columnMappings: [{ csvHeader: 'Title', sfFieldApiName: 'Title' }],
    });
  });

  it('keeps what was mapped by hand when a corrected file of the same columns is chosen again', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Contact', [field('LastName'), field('Title')]);
    await pickFile('Family,Title\nDoe,CEO\n', 'Doe');
    fireEvent.click(next());
    mapColumn('Family', 'LastName');
    mapColumn('Title', '');
    fireEvent.click(screen.getByTestId('csv-back-button'));
    await pickFile('Family,Title\nRoe,CTO\n', 'Roe');
    fireEvent.click(next());

    expect(mappedTo('Family')).toBe('LastName');
    expect(mappedTo('Title')).toBe('');
  });

  it('maps no column to the fields of an object it no longer imports into', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Title\nCEO\n', 'CEO');
    await pickObject('Contact', [field('Title')]);
    fireEvent.change(screen.getByTestId('csv-object-selector'), { target: { value: 'Account' } });
    fireEvent.click(next());

    // Account's fields are still being read: the check waits for them.
    expect(next().disabled).toBe(true);
    await answer('seed:describe-object', {
      objectApiName: 'Account',
      objectLabel: 'Account',
      fields: [field('Name')],
    });
    expect(mappedTo('Title')).toBe('');
    expect(next().disabled).toBe(true);
  });

  it('asks for the object again once another org is chosen, whose fields are not the first one’s', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Title\nCEO\n', 'CEO');
    await pickObject('Contact', [field('Title')]);
    expect(next().disabled).toBe(false);

    await pickOrg('org-two');
    expect((screen.getByTestId('csv-object-selector') as HTMLSelectElement).value).toBe('');
    expect(next().disabled).toBe(true);
  });

  /** What the extension answers of one value outside its restricted picklist. */
  const oneError = {
    valid: false,
    errorCount: 1,
    errorRowCount: 1,
    warningCount: 0,
    errors: [
      {
        row: 1,
        column: 'Industry',
        field: 'Industry',
        errorType: 'invalid_picklist',
        message: 'Invalid picklist value "Nope"',
        value: 'Nope',
      },
    ],
  };

  /** The wizard on its map step, two columns mapped onto Account. */
  async function openMapStep(moreRows = 0): Promise<void> {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('Industry', 'picklist')]);
    await pickFile(`Name,Industry\nAcme,Nope\n${'Globex,Energy\n'.repeat(moreRows)}`, 'Acme');
    fireEvent.click(next());
  }

  it('checks the file again after Fix and Re-validate, and shows the new answer in place of the old', async () => {
    await openMapStep();
    fireEvent.click(next());
    await answer('seed:csv:validate', oneError);
    fireEvent.click(screen.getByTestId('back-button'));
    mapColumn('Industry', '');
    fireEvent.click(next());

    expect(screen.queryByTestId('csv-validation-panel')).toBeNull();
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(2));
    expect(sent('seed:csv:validate')[1].payload).toMatchObject({ records: [{ Name: 'Acme' }] });
    await answer('seed:csv:validate', { valid: true, warningCount: 0, errors: [] });
    expect(screen.getByTestId('csv-step-execute')).toBeDefined();
  });

  it('stays on the mapping when the check left with Back answers afterwards', async () => {
    // Its valid answer opened Execute on the mapping as changed since, unchecked.
    await openMapStep();
    fireEvent.click(next());
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('csv-back-button'));
    mapColumn('Industry', '');
    await answer('seed:csv:validate', { valid: true, warningCount: 0, errors: [] });
    expect(screen.getByTestId('csv-step-map')).toBeDefined();

    fireEvent.click(next());
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(2));
  });

  it('goes back from Execute to the check and the mapping as they were left, until the import is asked to run', async () => {
    // Cancel alone was offered there, which lost the file and its mapping.
    await openMapStep();
    mapColumn('Industry', '');
    fireEvent.click(next());
    const valid = { valid: true, warningCount: 0, errors: [], errorCount: 0, errorRowCount: 0 };
    await answer('seed:csv:validate', valid);
    expect(screen.getByTestId('csv-step-execute')).toBeDefined();

    fireEvent.click(screen.getByTestId('csv-back-button'));
    expect(screen.getByTestId('validation-success')).toBeDefined();
    expect(sent('seed:csv:validate')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('csv-back-button'));
    expect(mappedTo('Name')).toBe('Name');
    expect(mappedTo('Industry')).toBe('');

    fireEvent.click(next());
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(2));
    await answer('seed:csv:validate', valid);
    fireEvent.click(screen.getByTestId('execute-button'));
    await waitFor(() => expect(sent('seed:csv:execute')).toHaveLength(1));
    expect(screen.queryByTestId('csv-back-button')).toBeNull();
    await answer('seed:csv:execute', { insertedCount: 1, failedCount: 0, errors: [] });
    expect(screen.getByTestId('csv-complete')).toBeDefined();
    expect(screen.queryByTestId('csv-back-button')).toBeNull();
  });

  it('keeps the keyboard on the step, then on the line that says the import runs, then on what it wrote', async () => {
    // Execute went with the import it started, and Proceed with the check: the
    // focus fell to the page until the end, and stayed there.
    await openMapStep();
    pressFromTheKeyboard(next());
    await answer('seed:csv:validate', oneError);
    expect(screen.getByRole('group', { name: 'Validate' })).toBe(document.activeElement);
    pressFromTheKeyboard(screen.getByTestId('back-button'));
    mapColumn('Industry', '');
    pressFromTheKeyboard(next());
    await answer('seed:csv:validate', { valid: true, warningCount: 0, errors: [] });
    expect(screen.getByRole('group', { name: 'Execute' })).toBe(document.activeElement);

    pressFromTheKeyboard(screen.getByTestId('execute-button'));
    expect(keyboardOn()).toBe('csv-running');
    await answer('seed:csv:execute', { insertedCount: 1, failedCount: 0, errors: [] });
    expect(keyboardOn()).toBe('csv-outcome');
    expect(screen.getByTestId('csv-outcome').textContent).toBe('1 record inserted');
  });

  it('hands the keyboard to why an import was refused, and takes it from nobody who moved on', async () => {
    await openMapStep();
    fireEvent.click(next());
    await answer('seed:csv:validate', { valid: true, warningCount: 0, errors: [] });
    pressFromTheKeyboard(screen.getByTestId('execute-button'));
    await answer(
      'seed:csv:execute',
      { message: 'No', code: 'API_BUDGET_EXCEEDED', retryable: false },
      'seed:csv:error',
    );
    expect(keyboardOn()).toBe('csv-error');

    pressFromTheKeyboard(screen.getByTestId('execute-button'));
    act(() => screen.getByTestId('csv-stop').focus());
    const elsewhere = document.body.appendChild(document.createElement('button'));
    elsewhere.focus();
    await answer('seed:csv:execute', { insertedCount: 1, failedCount: 0, errors: [] });
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('offers no way back from an import that failed once it may have written, as going on again would write twice', async () => {
    await openMapStep();
    fireEvent.click(next());
    await answer('seed:csv:validate', { valid: true, warningCount: 0, errors: [] });
    const failed = (code: string) =>
      answer('seed:csv:execute', { message: 'No', code, retryable: false }, 'seed:csv:error');
    fireEvent.click(screen.getByTestId('execute-button'));
    await failed('API_BUDGET_EXCEEDED');
    // Refused before it wrote: the file or its mapping can be changed first.
    expect(screen.getByTestId('csv-back-button')).toBeDefined();

    fireEvent.click(screen.getByTestId('execute-button'));
    await waitFor(() => expect(sent('seed:csv:execute')).toHaveLength(2));
    await failed('CSV_EXECUTE_FAILED');
    expect(screen.getByTestId('csv-error')).toBeDefined();
    expect(screen.queryByTestId('csv-back-button')).toBeNull();
  });

  it('names under the mapping the fields every new record needs, as long as no column goes to them', async () => {
    // They were named by the check alone, once Next was pressed.
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Contact', [
      { ...field('LastName'), label: 'Last Name', required: true },
      { ...field('Region__c'), label: 'Region', required: true, hasDefault: true },
      field('Title'),
    ]);
    await pickFile('Family,Title\nDoe,CEO\n', 'Doe');
    fireEvent.click(next());

    expect(screen.getByTestId('mapping-required-unmapped').textContent).toBe(
      'Every new record needs this field, and no column of the file goes to it: Last Name (LastName). Map a column to it, or add the missing column to the file.',
    );
    // A trigger of the org may fill it: the check is still offered.
    expect(next().disabled).toBe(false);
    mapColumn('Family', 'LastName');
    expect(screen.queryByTestId('mapping-required-unmapped')).toBeNull();
    mapColumn('Family', '');
    expect(screen.getByTestId('mapping-required-unmapped')).toBeDefined();
  });

  it('offers Proceed Anyway for one bad row of a long file, and says before Execute which values are in no list', async () => {
    await openMapStep(99);
    fireEvent.click(next());
    await answer('seed:csv:validate', {
      ...oneError,
      warningCount: 3,
      unlistedValues: [
        { field: 'LeadSource', count: 2 },
        { field: 'Rating', count: 1 },
      ],
    });
    fireEvent.click(screen.getByTestId('proceed-anyway-button'));

    expect(screen.queryByTestId('csv-unsent-rows')).toBeNull();
    expect(screen.getByTestId('csv-unlisted-values').textContent).toBe(
      "3 values are not in their picklist's list (LeadSource, Rating). These picklists take other values, so the import writes them as the file holds them.",
    );
  });

  it("goes on to Execute with values outside the list of a standard status, said to go in as any picklist's that takes others", async () => {
    await openMapStep(1);
    fireEvent.click(next());
    await answer('seed:csv:validate', {
      valid: true,
      errors: [],
      errorCount: 0,
      errorRowCount: 0,
      warningCount: 3,
      unlistedValues: [
        { field: 'StageName', count: 2 },
        { field: 'LeadSource', count: 1 },
      ],
    });

    expect(screen.getByTestId('csv-unlisted-values').textContent).toBe(
      "3 values are not in their picklist's list (StageName, LeadSource). These picklists take other values, so the import writes them as the file holds them.",
    );
    expect(screen.queryByText(/may refuse/)).toBeNull();
    expect(screen.getByTestId('execute-button')).toBeDefined();
  });

  it('says before Execute that every row may be refused, once sent on without a field every record needs', async () => {
    await openMapStep(2);
    fireEvent.click(next());
    await answer('seed:csv:validate', {
      valid: false,
      errors: [],
      errorCount: 0,
      errorRowCount: 0,
      warningCount: 0,
      requiredUnmapped: [{ field: 'CloseDate', label: 'Close Date' }],
    });
    fireEvent.click(screen.getByTestId('proceed-anyway-button'));

    expect(screen.getByTestId('csv-doubtful-rows').textContent).toBe(
      'The check found an error in 3 of the rows to send: the org may refuse them.',
    );
  });

  it('announces before Execute the rows Proceed Anyway sends, not those of the file, and says what becomes of the others', async () => {
    await openMapStep(99);
    fireEvent.click(next());
    await answer('seed:csv:validate', {
      ...oneError,
      errorCount: 6,
      errorRowCount: 5,
      unsentRowCount: 2,
    });
    fireEvent.click(screen.getByTestId('proceed-anyway-button'));

    expect(screen.getByTestId('csv-rows-to-send').textContent).toBe('98 records');
    expect(screen.getByTestId('csv-unsent-rows').textContent).toBe(
      '2 rows of the file will not be sent: each holds a number, a date or a checkbox that cannot be read. They will be counted as failed.',
    );
    expect(screen.getByTestId('csv-doubtful-rows').textContent).toBe(
      'The check found an error in 3 of the rows to send: the org may refuse them.',
    );
  });

  it('refuses a file whose rows run together or are shifted, says the line, and takes it once corrected', async () => {
    // Five rows of the first file were read as two, and nothing said so.
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('City')]);

    await pickFile('Name,City\nAcme,Lyon\n"Chez Paul" SARL,Paris\nBeta,Nice\n', /line 3/);
    expect(screen.queryByTestId('csv-preview')).toBeNull();
    expect(next().disabled).toBe(true);

    await pickFile('Name,City\nDupont, Fils et Cie,Paris\nBeta,Nice\n', /line 2/);
    expect(screen.queryByTestId('csv-preview')).toBeNull();
    expect(next().disabled).toBe(true);

    await pickFile(
      'Name,City\n"Dupont, Fils et Cie",Paris\n"""Chez Paul"" SARL",Paris\n',
      '"Chez Paul" SARL',
    );
    expect(screen.queryByTestId('csv-error')).toBeNull();
    expect(screen.getByText('Dupont, Fils et Cie')).toBeDefined();
    expect(next().disabled).toBe(false);
  });

  it('says of an empty file, and of a header with no record, why Next stays off', async () => {
    // The page said nothing of the first, and sent the second to a check that
    // answered "Invalid payload".
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('City')]);

    await pickFile('', /This file is empty/);
    expect(next().disabled).toBe(true);
    // A blank line above is passed over: the names are read under it.
    await pickFile(' \nAcme\n', /names its columns and holds no record/);
    expect(screen.getByTestId('csv-file-refusal').textContent).toContain(
      'its first line that is not blank is read as the names of the columns',
    );
    expect(next().disabled).toBe(true);
    await pickFile(';;\n;;\n', /This file is empty, or no line of it names a column/);
    expect(next().disabled).toBe(true);
    await pickFile('Name,City\n', /names its columns and holds no record/);
    expect(next().disabled).toBe(true);

    await pickFile('Name,City\nAcme,Lyon\n', 'Acme');
    expect(screen.queryByTestId('csv-file-refusal')).toBeNull();
    expect(next().disabled).toBe(false);
  });

  it('names in the zone the file chosen last, one refused too, still there once back from the mapping', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    expect(screen.queryByTestId('dropzone-chosen')).toBeNull();
    await pickFile('', /This file is empty/);
    expect(screen.getByTestId('dropzone-chosen').textContent).toBe('File chosen: export.csv');

    await pickObject('Account', [field('Name')]);
    await pickFile('Name\nAcme\n', 'Acme');
    fireEvent.click(next());
    fireEvent.click(screen.getByTestId('csv-back-button'));
    expect(screen.getByTestId('dropzone-chosen').textContent).toBe('File chosen: export.csv');
  });

  it('keeps saying why a file was refused once the object is chosen after it, until another file is chosen', async () => {
    // Choosing the object emptied the message: no preview, Next off, and
    // nothing on the page said why.
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Name,City\nAcme,Lyon\n"Chez Paul" SARL,Paris\nBeta,Nice\n', /line 3/);
    await pickObject('Account', [field('Name'), field('City')]);

    expect(screen.getByText(/line 3/)).toBeDefined();
    expect(screen.getByTestId('csv-file-refusal').textContent).toContain('line 3');
    expect(next().disabled).toBe(true);

    await pickFile('Name,City\nAcme,Lyon\n', 'Acme');
    expect(screen.queryByTestId('csv-file-refusal')).toBeNull();
    expect(next().disabled).toBe(false);
  });

  it('says why a file was refused and why an object could not be read, each apart, and clears each with its own choice', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Name,City\nAcme,Lyon\n"Chez Paul" SARL,Paris\n', /line 3/);
    fireEvent.change(await screen.findByTestId('csv-object-selector'), {
      target: { value: 'Account' },
    });
    await answer('seed:describe-object', { message: 'The org did not answer.' }, 'seed:error');

    expect(screen.getByTestId('csv-file-refusal').textContent).toContain('line 3');
    expect(screen.getByTestId('csv-error').textContent).toContain('The org did not answer.');

    await pickObject('Account', [field('Name'), field('City')]);
    expect(screen.queryByTestId('csv-error')).toBeNull();
    expect(screen.getByTestId('csv-file-refusal').textContent).toContain('line 3');
  });

  it('says above the preview which rows hold fewer cells than the header, and lets them through', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('City')]);
    await pickFile('Name,City\nAcme\nBeta,Nice\n', 'Acme');

    expect(screen.getByTestId('csv-file-notes').textContent).toBe(
      '1 row holds fewer cells than the header (line 2): the missing cells are read as empty.',
    );
    expect(next().disabled).toBe(false);

    await pickFile('Name,City\nGamma,Metz\n', 'Gamma');
    expect(screen.queryByTestId('csv-file-notes')).toBeNull();
  });

  it('says above the preview which line the columns were named by, when blank rows stand above it', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('City')]);
    await pickFile(';;\r\nAcme;Lyon;1\r\nBeta;Nice;2\r\n', 'Beta');

    // The record under the blank row names the columns: nothing said it was not sent.
    expect(screen.getByTestId('csv-file-notes').textContent).toBe(
      'The names of the columns were read from line 2 of the file, the first that is not blank. ' +
        'If that line is a record, put the names of the columns above it, then choose the file again.',
    );

    await pickFile('sep=;\r\nName;City\r\nGamma;Metz\r\n', 'Gamma');
    expect(screen.queryByTestId('csv-file-notes')).toBeNull();
  });

  it('sends no blank row Excel left in the file, and says above the preview which ones it leaves out', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('City')]);
    await pickFile('sep=;\r\nName;City\r\nAcme;Lyon\r\n;\r\nBeta;Nice\r\n;\r\n;\r\n', 'Beta');

    // The ones under the last record move no number, and are not named.
    expect(screen.getByTestId('csv-file-notes').textContent).toBe(
      '1 blank row is left out (line 4): the rows after it are numbered without it.',
    );
    fireEvent.click(next());
    fireEvent.click(next());
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(1));
    expect(sent('seed:csv:validate')[0].payload).toMatchObject({
      records: [
        { Name: 'Acme', City: 'Lyon' },
        { Name: 'Beta', City: 'Nice' },
      ],
    });
  });

  it('reads the CSV Excel saves in Western Europe with its accents, says so, and imports them', async () => {
    // Read as UTF-8, each accent went into the org as a replacement character.
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickObject('Account', [field('Name'), field('Industry')]);
    const bytes = Uint8Array.from('Name;Industry\nSociété Générale;Energy\n', (character) =>
      character.charCodeAt(0),
    );
    await pickFile(bytes, 'Société Générale');

    expect(screen.getByTestId('csv-file-notes').textContent).toContain(
      'it was read as Windows-1252, the usual format of an Excel CSV in Western Europe. Check one of its words: Société.',
    );
    fireEvent.click(next());
    fireEvent.click(next());
    await waitFor(() => expect(sent('seed:csv:validate')).toHaveLength(1));
    expect(sent('seed:csv:validate')[0].payload).toMatchObject({
      records: [{ Name: 'Société Générale', Industry: 'Energy' }],
    });
  });

  it('refuses a file in another encoding, and one it cannot read, saying what to do', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Name\nAcme\n', 'Acme');
    await pickFile(Uint8Array.from([0x4e, 0x0a, 0x83, 0x66, 0x81, 0x5b]), /save it as "CSV UTF-8"/);
    expect(screen.queryByTestId('csv-preview')).toBeNull();

    const read = vi.spyOn(FileReader.prototype, 'readAsArrayBuffer').mockImplementation(function (
      this: FileReader,
    ) {
      this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>);
    });
    await pickFile('Name\nBeta\n', /could not be read/);
    read.mockRestore();
  });

  it('leaves behind, with the org, why the fields of one of its objects could not be read', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Name,City\nAcme,Lyon\n"Chez Paul" SARL,Paris\n', /line 3/);
    fireEvent.change(await screen.findByTestId('csv-object-selector'), {
      target: { value: 'Account' },
    });
    await answer('seed:describe-object', { message: 'The org did not answer.' }, 'seed:error');
    expect(screen.getByTestId('csv-error')).toBeDefined();

    await pickOrg('org-two');
    expect(screen.queryByTestId('csv-error')).toBeNull();
    // Said of the file, which is the same.
    expect(screen.getByTestId('csv-file-refusal').textContent).toContain('line 3');
  });

  it('says why the fields of an object could not be read, and asks for the object again', async () => {
    render(<CsvUploadWizard onBack={vi.fn()} />);
    await pickOrg();
    await pickFile('Name\nAcme\n', 'Acme');
    const object = await screen.findByTestId('csv-object-selector');
    fireEvent.change(object, { target: { value: 'Account' } });
    await answer('seed:describe-object', { message: 'The org did not answer.' }, 'seed:error');

    expect(screen.getByTestId('csv-error').textContent).toContain('The org did not answer.');
    expect((screen.getByTestId('csv-object-selector') as HTMLSelectElement).value).toBe('');
    expect(next().disabled).toBe(true);

    await pickObject('Account', [field('Name')]);
    expect(screen.queryByTestId('csv-error')).toBeNull();
    expect(next().disabled).toBe(false);
  });
});
