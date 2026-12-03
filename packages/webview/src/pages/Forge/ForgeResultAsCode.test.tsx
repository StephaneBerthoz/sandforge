import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { ForgeConfig, ForgeGraph, SalesforceOrg } from '@sandforge/shared';
import { useForgeStore } from '../../stores/useForgeStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { ForgeResultAsCode } from './ForgeResultAsCode';

const save = vi.fn();
vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save, saving: false }),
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
  useOrgStore.setState({
    orgs: [
      { id: 'org-src', alias: 'uat', tags: [] },
      { id: 'org-tgt', alias: 'dev-1', tags: [] },
    ] as unknown as SalesforceOrg[],
  });
  useForgeStore.setState({ config: config(), graph: GRAPH });
});

describe('ForgeResultAsCode', () => {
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

  it('offers no template for a clone of the whole org, whose line says all it does', () => {
    useForgeStore.setState({ config: config({ inputMode: 'org', depth: 'all' }) });
    render(<ForgeResultAsCode recordCount={1} />);
    expect(screen.queryByTestId('forge-export-run-template')).toBeNull();
    expect(screen.getByTestId('forge-result-code-text').textContent).toBe(
      'npx sandforge clone --dry-run --source uat --target dev-1 --depth all',
    );
  });

  it('gives nothing when an org of the run is not on this machine any more', () => {
    useOrgStore.setState({ orgs: [] });
    const { container } = render(<ForgeResultAsCode recordCount={1} />);
    expect(container.textContent).toBe('');
  });
});
