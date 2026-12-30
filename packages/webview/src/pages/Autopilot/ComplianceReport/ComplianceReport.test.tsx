import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { ComplianceReport as ComplianceReportData } from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { dateTimeFormat } from '../../../utils/formatters';
import { ComplianceReport } from './ComplianceReport';
import { keyboardWentOnTo } from '../../../test/keyboardFocus';

/** Fixture report returned by the autopilot:compliance-report response. */
const REPORT: ComplianceReportData = {
  id: 'report-1',
  framework: 'gdpr',
  generatedAt: '2026-08-06T00:00:00.000Z',
  sourceOrgId: 'org-1',
  targetOrgId: 'org-2',
  totalFieldsScanned: 120,
  piiFieldsDetected: 2,
  piiFieldsAnonymized: 2,
  entries: [
    {
      objectApiName: 'Contact',
      fieldApiName: 'Email',
      piiCategory: 'PII',
      anonymizationMethod: 'hash',
      recordsAnonymized: 80,
      ruleApplied: 'gdpr-email',
      userOverridden: false,
    },
  ],
  objectSummaries: [],
  overallStatus: 'pass',
  checksumSha256: 'abc123',
};

/** Mock bridge query — state driven per test. */
interface QueryState {
  /**
   * The envelope the handler actually posts, `{ report }`, not a bare report.
   * This mock used to hand the component an already-unwrapped report, so the
   * component could read `payload` as the report and still pass here while
   * crashing in production. Mocking the shape the product emits is the only
   * version of this test worth having.
   */
  data: { report: ComplianceReportData } | null;
  loading: boolean;
  error: string | null;
  refetch: ReturnType<typeof vi.fn>;
}

let queryState: QueryState;

vi.mock('../../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => queryState,
}));

/** What the page asks the host to save: the file's name and its text. */
const save = vi.fn<(name: string, text: string) => void>();
vi.mock('../../../hooks/useFileSave', () => ({ useFileSave: () => ({ save }) }));

/** When each node settled, as the store keeps it: what ComplianceTimeline reads. */
let nodeFinishes: Record<string, { status: 'completed' | 'failed' | 'skipped'; at: number }>;

/** Mock autopilot store (only ComplianceTimeline still consumes it). */
vi.mock('../../../stores/useAutopilotStore', () => ({
  useAutopilotStore: (selector: (state: { nodeFinishes: typeof nodeFinishes }) => unknown) =>
    selector({ nodeFinishes }),
}));

/** A time as the timeline writes it, in the panel's language. */
const shown = (at: number): string =>
  dateTimeFormat({ dateStyle: 'short', timeStyle: 'medium' }).format(new Date(at));

describe('ComplianceReport', () => {
  beforeEach(() => {
    queryState = { data: { report: REPORT }, loading: false, error: null, refetch: vi.fn() };
    nodeFinishes = {};
    save.mockClear();
  });

  it('dates each finished object by the message that finished it, in the order they finished', () => {
    // Every object was stamped with the time the report was drawn, the same
    // for all and moving on every redraw, and a node still writing read
    // "Completed".
    const accountAt = Date.UTC(2026, 9, 31, 9, 15, 2);
    const contactAt = Date.UTC(2026, 9, 31, 9, 17, 45);
    const caseAt = Date.UTC(2026, 9, 31, 9, 18, 3);
    nodeFinishes = {
      Contact: { status: 'completed', at: contactAt },
      Case: { status: 'failed', at: caseAt },
      Account: { status: 'skipped', at: accountAt },
    };
    render(<ComplianceReport />);

    const rows = within(screen.getByTestId('compliance-timeline')).getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'compliance-timeline-Account',
      'compliance-timeline-Contact',
      'compliance-timeline-Case',
    ]);
    const contact = screen.getByTestId('compliance-timeline-Contact');
    expect(contact.querySelector('time')?.textContent).toBe(shown(contactAt));
    expect(contact.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(contactAt).toISOString(),
    );
    // Its anonymized fields, as the report counts them.
    expect(contact.textContent).toContain('Completed — 1 PII field');
    expect(screen.getByTestId('compliance-timeline-Case').textContent).toContain('Failed');
    expect(screen.getByTestId('compliance-timeline-Account').textContent).toContain('Skipped');
    expect(screen.getByTestId('compliance-timeline-Account').textContent).not.toContain('PII');
    expect(screen.getByRole('heading', { name: 'When each object finished' })).toBeDefined();
  });

  it('draws no timeline when no object finished, rather than one with times nobody stamped', () => {
    render(<ComplianceReport />);

    expect(screen.queryByTestId('compliance-timeline')).toBeNull();
    expect(screen.queryByText(/Timeline/)).toBeNull();
    expect(screen.getByTestId('compliance-rules-table')).toBeDefined();
  });

  it('names its timeline and a custom framework in the language the panel is set to', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      nodeFinishes = { Contact: { status: 'completed', at: Date.UTC(2026, 9, 31, 9, 0, 0) } };
      queryState = { ...queryState, data: { report: { ...REPORT, framework: 'custom' } } };
      render(<ComplianceReport />);

      expect(
        screen.getByRole('heading', { name: "Quand chaque objet s'est terminé" }),
      ).toBeDefined();
      expect(screen.getByTestId('report-framework').textContent).toBe('Personnalisé');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says where the fields it detected and did not anonymize are, when the run wrote none of their object', () => {
    const { rerender } = render(<ComplianceReport />);
    expect(screen.queryByTestId('report-not-written')).toBeNull();

    queryState = { ...queryState, data: { report: { ...REPORT, piiFieldsDetected: 3 } } };
    rerender(<ComplianceReport />);

    expect(screen.getByTestId('report-not-written').textContent).toBe(
      '1 of these fields is on an object the run counted no record written of.',
    );
    expect(screen.queryByTestId('report-may-hold')).toBeNull();
  });

  it('says the org may hold records of the objects whose calls lost their answer', () => {
    queryState = {
      ...queryState,
      data: { report: { ...REPORT, piiFieldsDetected: 4, mayHaveWritten: ['Contact', 'Lead'] } },
    };
    render(<ComplianceReport />);

    expect(screen.getByTestId('report-may-hold').textContent).toBe(
      'Calls that sent records of Contact, Lead broke once sent: the org may hold records the run ' +
        'did not count. The In this org tab of Reports gives, for this run, the command that finds ' +
        'them and deletes them.',
    );
  });

  it('says in the language of the panel how each field was anonymized and what it holds, and exports the codes', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const entries = [
        { ...REPORT.entries[0], anonymizationMethod: 'nullify' as const, ruleApplied: 'custom' },
      ];
      queryState = { ...queryState, data: { report: { ...REPORT, entries } } };
      render(<ComplianceReport />);

      const cells = [
        ...screen.getByTestId('compliance-rules-table').querySelectorAll('tbody td'),
      ].map((cell) => cell.textContent);
      expect(cells).toEqual([
        'Contact',
        'Email',
        'Donnée personnelle',
        'Vider le champ',
        '80',
        'Personnalisé',
      ]);

      fireEvent.click(screen.getByTestId('compliance-export-json'));
      const [, exported] = save.mock.calls[0]!;
      expect(JSON.parse(exported).entries).toEqual(entries);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should render without crashing', () => {
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-report')).toBeDefined();
  });

  it('should show the report title', () => {
    render(<ComplianceReport />);
    expect(screen.getByText('Compliance Report')).toBeDefined();
  });

  it('should show export JSON button', () => {
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-export-json')).toBeDefined();
  });

  it('should show framework badge from the report', () => {
    render(<ComplianceReport />);
    expect(screen.getByTestId('report-framework').textContent).toContain('GDPR');
  });

  it('should show entries table with real report entries', () => {
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-rules-table')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
    expect(screen.getByText('Email')).toBeDefined();
    expect(screen.getByText('gdpr-email')).toBeDefined();
  });

  it('says its counts are the records the run wrote, read back nowhere, and its SHA-256 no signature', () => {
    render(<ComplianceReport />);
    expect(screen.getByText('Records written')).toBeDefined();
    const note = screen.getByTestId('compliance-written-note').textContent ?? '';
    expect(note).toContain('Nothing is read back from the target');
    expect(note).toContain('not a signature');
  });

  it('says its checksum is the SHA-256 of its entries, not of the file it exports', () => {
    // The exported file holds the checksum itself: its own SHA-256 never
    // equals it, and an auditor who hashed the file took it for altered.
    render(<ComplianceReport />);
    const note = screen.getByTestId('compliance-written-note').textContent ?? '';
    expect(note).toContain('checksumSha256, the SHA-256 of its entries');
    expect(note).not.toContain('exported file');
  });

  it('should show a loading state while the report is fetched', () => {
    queryState = { ...queryState, data: null, loading: true };
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-report-loading')).toBeDefined();
  });

  it('should show an error state with retry when the fetch fails', () => {
    queryState = { ...queryState, data: null, error: 'report boom' };
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-report-error')).toBeDefined();
    fireEvent.click(screen.getByTestId('compliance-retry'));
    expect(queryState.refetch).toHaveBeenCalled();
  });

  it('keeps what failed and its Retry, with the keyboard on it, while the report is read again, then goes on to the report', async () => {
    // Retry gave way to "Loading" as it was pressed, and took the keyboard along.
    queryState = { ...queryState, data: null, error: 'report boom' };
    const { rerender } = render(<ComplianceReport />);
    const retry = screen.getByTestId('compliance-retry');
    retry.focus();

    queryState = { ...queryState, error: null, loading: true };
    rerender(<ComplianceReport />);

    expect(screen.getByTestId('compliance-retry')).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId('compliance-report-error').textContent).toContain('report boom');
    expect(screen.queryByTestId('compliance-report-loading')).toBeNull();

    queryState = { ...queryState, data: { report: REPORT }, loading: false };
    rerender(<ComplianceReport />);
    expect(await keyboardWentOnTo()).toBe('compliance-report-title');
  });

  it('says it is loading, not that there is nothing, before its first read is sent', () => {
    queryState = { ...queryState, data: null, loading: false, error: null };
    render(<ComplianceReport />);
    expect(screen.getByTestId('compliance-report-loading')).toBeDefined();
  });
});
