import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PipelineDefinition, PipelineSyncConfigInfo, SalesforceOrg } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { RunConfirm } from './RunConfirm';
import { actsToConfirm } from './runActs';

const ORGS = [
  { id: 'org-uat', alias: 'UAT', username: 'qa@example.com' },
  { id: 'org-dev', alias: 'DEV', username: 'dev@example.com' },
] as unknown as SalesforceOrg[];
const SYNCS: PipelineSyncConfigInfo[] = [
  {
    id: 'carries',
    name: 'Accounts',
    valid: true,
    targetOrgId: 'org-dev',
    deletes: { carried: true },
  },
  {
    id: 'byId',
    name: 'Cleanup',
    valid: true,
    targetOrgId: 'org-dev',
    deletes: { byId: ['Account', 'Contact'] },
  },
  {
    id: 'both',
    name: 'All',
    valid: true,
    targetOrgId: 'org-dev',
    deletes: { carried: true, byId: ['Lead'] },
  },
];
const TEMPLATES = [
  { id: 'tpl', name: 'GDPR', builtIn: false, objects: ['Contact', 'Lead'] },
  { id: 'auto', name: 'Recognized', builtIn: true, objects: [] },
];

const pipelineOf = (...steps: unknown[]): PipelineDefinition =>
  ({ id: 'p', name: 'Nightly', steps }) as unknown as PipelineDefinition;
const mask = (config: Record<string, unknown> = {}): unknown => ({
  id: 's1',
  name: 'Mask people',
  type: 'anonymize',
  config: { orgId: 'org-uat', templateId: 'tpl', ...config },
});
const copy = (configId: string): unknown => ({
  id: 's2',
  name: 'Copy',
  type: 'sync',
  config: { configId },
});
const REWIND = { id: 's3', name: 'Back', type: 'rewind', config: { orgId: 'org-dev' } };

function open(pipeline: PipelineDefinition): { onConfirm: () => void; onClose: () => void } {
  const calls = { onConfirm: vi.fn(), onClose: vi.fn() };
  render(
    <RunConfirm
      open
      pipeline={pipeline}
      acts={actsToConfirm(pipeline, SYNCS)}
      orgs={ORGS}
      syncConfigs={SYNCS}
      maskingTemplates={TEMPLATES}
      {...calls}
    />,
  );
  return calls;
}

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the question a click on Run asks', () => {
  it('says what each step writes over or deletes, and runs once the orgs are typed', () => {
    const { onConfirm } = open(pipelineOf(mask(), copy('carries'), REWIND));

    const steps = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect(steps).toEqual([
      'Mask peopleMasks Contact, Lead in UAT with “GDPR”: a snapshot of the values is taken, ' +
        'then they are written over.',
      'CopyRuns “Accounts” into DEV and deletes there what was deleted in its source.',
      'BackPuts DEV back to its checkpoint, reverting or deleting every change anyone made since.',
    ]);
    const run = screen.getByRole('button', { name: 'Run Pipeline' });
    fireEvent.click(run);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'UAT, DEV' } });
    fireEvent.click(run);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('says a condition, a history it deletes, and an automatic template whose objects are not read yet', () => {
    open(pipelineOf(mask({ object: 'Lead', where: "Title = 'QA'", purgeHistory: true })));
    expect(screen.getByRole('listitem').textContent).toContain('Masks Lead in UAT');
    expect(screen.getByRole('listitem').textContent).toContain(
      'Only the records its condition keeps. Then deletes, for good, the field history',
    );
    // The condition's values are the step's: the page that shows them is its own.
    expect(screen.getByRole('listitem').textContent).not.toContain('QA');
  });

  it('names the org alone for a template that lists no object', () => {
    open(pipelineOf(mask({ templateId: 'auto' })));
    expect(screen.getByRole('listitem').textContent).toContain(
      'Masks the records of UAT with “Recognized”',
    );
  });

  it('says a Sync that deletes the records holding the ids of its source, beside what it carries over', () => {
    open(pipelineOf(copy('byId'), { ...(copy('both') as object), id: 's4' }));
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'CopyRuns “Cleanup” into DEV and deletes there the records of Account, Contact that hold ' +
        'the ids it reads in its source.',
      'CopyRuns “All” into DEV and deletes there what was deleted in its source. It also deletes ' +
        'there the records of Lead that hold the ids it reads in its source.',
    ]);
  });

  it('is asked in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    open(pipelineOf(mask()));
    expect(screen.getByTestId('danger-title').textContent).toBe('Exécuter « Nightly » ?');
    expect(screen.getByRole('listitem').textContent).toContain('Masque Contact, Lead dans UAT');
  });
});
