import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import {
  FORGE_DEFAULT_ANONYMIZATION_RULES,
  type ForgeConfig,
  type ForgeGraph,
  type SalesforceOrg,
} from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { ForgeResultAsCode } from './ForgeResultAsCode';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const save = vi.fn();
let saving = false;
vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save, saving }),
}));

/** A clone of one account and what hangs from it, as the results hold it. */
function config(overrides: Partial<ForgeConfig> = {}): ForgeConfig {
  return {
    inputMode: 'record',
    recordId: '001000000000001AAA',
    depth: 'custom',
    customDepth: 3,
    sourceOrgId: 'org-src',
    targetOrgId: 'org-tgt',
    anonymizePII: true,
    skipEmpty: true,
    batchSize: 'auto',
    picklistValueMappings: [
      { objectApiName: 'Account', fieldApiName: 'Industry', from: 'A', to: 'B' },
    ],
    ...overrides,
  } as ForgeConfig;
}

const GRAPH = {
  nodes: [
    {
      objectApiName: 'Account',
      included: true,
      recordCount: 1,
      piiFields: ['Phone'],
      anonymizeFields: ['Phone'],
    },
  ],
  edges: [],
  totalRecords: 1,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
} as unknown as ForgeGraph;

beforeEach(() => {
  save.mockReset();
  saving = false;
  useOrgStore.setState({
    orgs: [
      { id: 'org-src', alias: 'uat', tags: [] },
      { id: 'org-tgt', alias: 'dev-1', tags: [] },
    ] as unknown as SalesforceOrg[],
  });
  useForgeStore.setState({
    config: config(),
    graph: GRAPH,
    anonymizationRules: { ...FORGE_DEFAULT_ANONYMIZATION_RULES },
    fileCopy: { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false },
    muteAutomation: false,
    checkpointFirst: false,
  });
});

describe('ForgeResultAsCode', () => {
  it('names an org with no alias of its own <alias> on the line, says how to give it one, and never shows the username', () => {
    // The registry keeps the username as the alias of an org the CLI holds
    // with none: the line showed the person's login, to be pasted to a team.
    useOrgStore.setState({
      orgs: [
        {
          id: 'org-src',
          alias: 'someone@example.com',
          username: 'someone@example.com',
          organizationName: 'Example Workspace',
          orgId: '00D000000000001AAA',
          tags: [],
        },
        { id: 'org-tgt', alias: 'dev-1', username: 'someone@example.com.dev1', tags: [] },
      ] as unknown as SalesforceOrg[],
    });
    const { container } = render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source "<alias>" --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account-clone.json',
    );
    const note = screen.getByTestId('forge-result-code-no-alias').textContent ?? '';
    expect(note).toContain('Example Workspace');
    expect(note).toContain('sf alias set <alias>=<username>');
    expect(note).not.toContain('dev-1');
    expect(container.textContent).not.toContain('someone@example.com');
  });

  it('exports the run as the template the line and the resource read, its decisions in it', () => {
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account-clone.json',
    );
    fireEvent.click(screen.getByTestId('forge-export-run-template'));
    const [name, text] = save.mock.calls[0] as [string, string];
    expect(name).toBe('forge-template-account-clone.json');
    const template = JSON.parse(text) as {
      config: ForgeConfig;
      anonymization: { fields?: unknown };
    };
    expect(template.config.picklistValueMappings).toHaveLength(1);
    // The org the clone reads from is a role of the file, never the editor's id.
    expect(template.config).not.toHaveProperty('sourceOrgId');
    expect(template.anonymization.fields).toEqual([
      { objectApiName: 'Account', fieldNames: ['Phone'] },
    ]);
  });

  it('copies a resource that names the template the export writes, by its file and its id', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    render(<ForgeResultAsCode recordCount={1} />);
    fireEvent.click(screen.getByTestId('forge-export-run-template'));
    const [, text] = save.mock.calls[0] as [string, string];
    const { id } = JSON.parse(text) as { id: string };
    fireEvent.click(screen.getByTestId('forge-result-code-yaml'));
    const yaml = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(yaml).toContain('file: "forge-template-account-clone.json"');
    expect(yaml).toContain(`id: "${id}"`);
  });

  it('offers no template for a clone of the whole org, whose line asks its anonymization', () => {
    useForgeStore.setState({
      config: config({ inputMode: 'org', depth: 'all', picklistValueMappings: undefined }),
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.queryByTestId('forge-export-run-template')).toBeNull();
    expect(screen.queryByTestId('forge-export-run-choices')).toBeNull();
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize',
    );
    expect(screen.getByTestId('forge-result-code-yaml')).toBeTruthy();
    expect(screen.getByTestId('forge-result-code-hint').textContent).toContain(
      'the line and the resource say its anonymization, each category by its default method',
    );
  });

  it('asks for the files, the mute and the checkpoint Review chose, and says no resource takes them', () => {
    useForgeStore.setState({
      fileCopy: { enabled: true, maxFileSizeMB: 10, acceptedAsIs: true },
      muteAutomation: true,
      checkpointFirst: true,
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 ' +
        '--record 001000000000001AAA --template forge-template-account-clone.json ' +
        '--files --files-as-is --mute-automation --checkpoint-first',
    );
    const hint = screen.getByTestId('forge-result-code-hint').textContent;
    expect(hint).toContain(
      'The line also takes --files, --files-as-is, --mute-automation, --checkpoint-first',
    );
    expect(hint).toContain('a forge resource has no key for them');
    expect(hint).toContain("its checkpoint is its file's own (checkpoint.before)");
    expect(hint).toContain('their content is not anonymized');
  });

  it('says a sample copies no files, whatever Review chose, and puts none on its line', () => {
    useForgeStore.setState({
      config: config({
        inputMode: 'org',
        depth: 'all',
        picklistValueMappings: undefined,
        sample: {},
      }),
      fileCopy: { enabled: true, maxFileSizeMB: 10, acceptedAsIs: true },
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize ' +
        '--fit share',
    );
    expect(screen.getByTestId('forge-result-code-hint').textContent).toContain(
      'A sample of the whole org copies no files',
    );
  });

  it('says nothing of the files, the mute or the checkpoint of a run that had none', () => {
    render(<ForgeResultAsCode recordCount={1} />);
    const hint = screen.getByTestId('forge-result-code-hint').textContent;
    expect(hint).not.toContain('The line also takes');
    expect(hint).not.toContain('--files');
  });

  it('says on the line how many records a run past 10 000 takes', () => {
    useForgeStore.setState({
      config: config({ inputMode: 'org', depth: 'all', picklistValueMappings: undefined }),
    });
    render(<ForgeResultAsCode recordCount={41_250} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all --anonymize ' +
        '--max-total 42000',
    );
  });

  it('says a run past 1,000,000 records is given as a line alone for its records, and speaks of no resource it does not show', () => {
    useForgeStore.setState({ muteAutomation: true });
    const why =
      'This run took more records than a forge resource of sandforge.yaml lets one write (1,000,000), so only the line is given.';
    for (const [over, reads] of [
      [
        {
          inputMode: 'soql',
          recordId: undefined,
          soqlQuery: 'SELECT Id FROM Account',
          queryScope: 'tables',
        },
        "The line reads the run's template, forge-template-account-clone.json",
      ],
      [
        { inputMode: 'org', depth: 'all', picklistValueMappings: undefined },
        'A clone of the whole org takes no template: the line says its anonymization',
      ],
      [
        { inputMode: 'org', depth: 'all', excludedObjects: ['Task'] },
        "The line reads the run's choices from forge-choices-whole-org.json",
      ],
    ] as const) {
      useForgeStore.setState({ config: config(over as Partial<ForgeConfig>) });
      const { unmount } = render(<ForgeResultAsCode recordCount={1_250_000} />);
      expect(screen.getByTestId('forge-result-code-text').textContent).toContain(
        '--max-total 1251000 --mute-automation',
      );
      expect(screen.queryByTestId('forge-result-code-yaml')).toBeNull();
      const hint = screen.getByTestId('forge-result-code-hint').textContent ?? '';
      expect(hint).toContain(reads);
      expect(hint).toContain(why);
      // The reason above is the one mention of a resource.
      expect(hint.split(why).join('')).not.toMatch(/resource/i);
      unmount();
    }
  });

  it('exports the choices Review made on the whole org, the objects left out on the graph among them, and copies no resource', () => {
    useForgeStore.setState({
      config: config({ inputMode: 'org', depth: 'all', excludedObjects: ['Task'] }),
      graph: {
        ...GRAPH,
        nodes: [
          ...GRAPH.nodes,
          { ...GRAPH.nodes[0], objectApiName: 'Contact', included: false, leftOutByUser: true },
        ],
      } as ForgeGraph,
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all ' +
        '--config forge-choices-whole-org.json --anonymize',
    );
    fireEvent.click(screen.getByTestId('forge-export-run-choices'));
    const [name, text] = save.mock.calls[0] as [string, string];
    expect(name).toBe('forge-choices-whole-org.json');
    expect(JSON.parse(text)).toEqual({
      excludedObjects: ['Task', 'Contact'],
      picklistValueMappings: [
        { objectApiName: 'Account', fieldApiName: 'Industry', from: 'A', to: 'B' },
      ],
    });
    expect(screen.queryByTestId('forge-result-code-yaml')).toBeNull();
    const hint = screen.getByTestId('forge-result-code-hint').textContent;
    expect(hint).toContain("The line reads the run's choices from forge-choices-whole-org.json");
    expect(hint).toContain('so none is offered');
  });

  it.each(['forge-export-run-template', 'forge-export-run-choices'])(
    'keeps the keyboard on %s while VS Code asks where to save',
    (button) => {
      if (button === 'forge-export-run-choices') {
        useForgeStore.setState({ config: config({ inputMode: 'org', excludedObjects: ['Task'] }) });
      }
      const { rerender } = render(<ForgeResultAsCode recordCount={1} />);
      pressFromTheKeyboard(screen.getByTestId(button));
      saving = true;
      rerender(<ForgeResultAsCode recordCount={2} />);

      fireEvent.click(screen.getByTestId(button));

      expect(save).toHaveBeenCalledTimes(1);
      expect(keyboardOn()).toBe(button);
    },
  );

  it('exports the methods chosen on the whole org and the fields taken out, and says the line reads them', () => {
    const rules = { ...FORGE_DEFAULT_ANONYMIZATION_RULES, email: 'hash' } as const;
    useForgeStore.setState({
      config: config({ inputMode: 'org', depth: 'all', picklistValueMappings: undefined }),
      anonymizationRules: rules,
      graph: {
        ...GRAPH,
        nodes: [
          { ...GRAPH.nodes[0], piiFields: ['Phone', 'Site'], anonymizeFields: ['Phone'] },
          { ...GRAPH.nodes[0], objectApiName: 'Lead', included: false, anonymizeFields: [] },
        ],
      } as ForgeGraph,
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toContain(
      '--config forge-choices-whole-org.json --anonymize',
    );
    fireEvent.click(screen.getByTestId('forge-export-run-choices'));
    const [, text] = save.mock.calls[0] as [string, string];
    expect(JSON.parse(text)).toEqual({
      anonymization: { rules, fieldsAsRead: { Account: ['Site'] } },
    });
    expect(screen.queryByTestId('forge-result-code-yaml')).toBeNull();
    expect(screen.getByTestId('forge-result-code-hint').textContent).toContain(
      'the anonymization methods and the personal fields copied as they are',
    );
  });

  it('copies the resource of a whole org cloned in the mode everything, which it asks too', () => {
    useForgeStore.setState({
      config: config({
        inputMode: 'org',
        depth: 'all',
        anonymizationMode: 'everything',
        picklistValueMappings: undefined,
      }),
    });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.getByTestId('forge-result-code-text').textContent).toContain(
      '--depth all --anonymize-everything',
    );
    expect(screen.getByTestId('forge-result-code-yaml')).toBeTruthy();
    expect(screen.getByTestId('forge-result-code-hint').textContent).not.toContain(
      'so none is offered',
    );
  });

  it('gives nothing when an org of the run is not on this machine any more', () => {
    useOrgStore.setState({ orgs: [] });
    const { container } = render(<ForgeResultAsCode recordCount={1} />);
    expect(container.textContent).toBe('');
  });
});
