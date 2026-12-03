import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { FrozenAsCode } from './FrozenAsCode';

interface QueryState {
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  refetch: ReturnType<typeof vi.fn>;
}

let query: QueryState;
const asked: Array<{ type: string; payload: unknown }> = [];
const exportMutation = {
  mutate: vi.fn(),
  data: null,
  loading: false,
  error: null,
  errorCode: null,
  reset: vi.fn(),
  requestId: null,
};

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    asked.push({ type, payload });
    return query;
  },
}));
vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => exportMutation,
}));
vi.mock('../../hooks/useFileSave', () => ({
  useFileSave: () => ({ save: vi.fn(), saving: false }),
}));

const DIGEST = `sha256:${'b2'.repeat(32)}`;
const YAML = 'resources:\n  frozen-case:\n    kind: "frozen"\n';

function answered(data: unknown): QueryState {
  return { data, loading: false, error: null, errorCode: null, refetch: vi.fn() };
}

beforeEach(() => {
  useOrgStore.setState({ orgs: [] });
  asked.length = 0;
  exportMutation.mutate.mockReset();
  query = answered({
    configFile: 'case.sandforge-frozen.json',
    line: 'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1',
    yaml: YAML,
    dataset: { version: '1.3.0', digest: DIGEST },
    datasetDir: '/home/me/.sandforge-sas/dataset',
    places: [],
  });
});

describe('FrozenAsCode', () => {
  it('asks for the code of the dataset into the org named, and shows the line and the resource', () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    render(<FrozenAsCode targetOrgId="00D000000000002AAA" testId="frozen-load-as-code" />);

    expect(asked.at(-1)).toEqual({
      type: 'frozen:asCode',
      payload: { targetOrgId: '00D000000000002AAA' },
    });
    expect(screen.getByTestId('frozen-load-as-code-code-text').textContent).toBe(
      'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target dev-1',
    );
    fireEvent.click(screen.getByTestId('frozen-load-as-code-code-yaml'));
    expect(writeText).toHaveBeenCalledWith(YAML);
    const note = screen.getByTestId('frozen-load-as-code-code-hint').textContent ?? '';
    expect(note).toContain('case.sandforge-frozen.json');
    expect(note).toContain('SANDFORGE_FROZEN_DATASET');
    expect(note).toContain('/home/me/.sandforge-sas/dataset');
    expect(note).not.toContain('--sas-dir');
  });

  it('says how to give an alias to an org to load into that has none of its own, named as the page names it', () => {
    useOrgStore.setState({
      orgs: [
        {
          id: '00D000000000002AAA',
          alias: 'someone@example.com',
          username: 'someone@example.com',
          organizationName: 'Example Workspace',
          tags: [],
        } as unknown as SalesforceOrg,
      ],
    });
    query = answered({
      ...(query.data as Record<string, unknown>),
      line: 'npx sandforge frozen load --dry-run --config case.sandforge-frozen.json --target "<alias>"',
    });
    const { container } = render(
      <FrozenAsCode targetOrgId="00D000000000002AAA" testId="frozen-load-as-code" />,
    );
    const note = screen.getByTestId('frozen-load-as-code-code-no-alias').textContent ?? '';
    expect(note).toContain('Example Workspace');
    expect(note).toContain('sf alias set <alias>=<username>');
    expect(container.textContent).not.toContain('someone@example.com');
  });

  it('says the line names folders of this machine when the panel keeps its own elsewhere', () => {
    query = answered({
      ...(query.data as Record<string, unknown>),
      line: 'npx sandforge frozen load --dry-run --config c.json --target dev-1 --sas-dir /w/sas',
      places: ['sasDir'],
    });
    render(<FrozenAsCode targetOrgId="00D000000000002AAA" testId="frozen-load-as-code" />);
    expect(screen.getByTestId('frozen-load-as-code-code-hint').textContent).toContain('--sas-dir');
  });

  it('copies the resource alone, and says where the line comes from, with no org to load into', () => {
    const withoutLine: Record<string, unknown> = { ...(query.data as Record<string, unknown>) };
    delete withoutLine['line'];
    query = answered(withoutLine);
    render(<FrozenAsCode testId="frozen-extract-as-code" />);
    expect(asked.at(-1)?.payload).toEqual({});
    expect(screen.queryByTestId('frozen-extract-as-code-code-text')).toBeNull();
    expect(screen.getByTestId('frozen-extract-as-code-yaml')).not.toBeNull();
    expect(screen.getByTestId('frozen-extract-as-code-no-target').textContent).toContain('Load');
  });

  it('exports the configuration the line and the resource read', () => {
    render(<FrozenAsCode targetOrgId="00D000000000002AAA" testId="frozen-load-as-code" />);
    fireEvent.click(screen.getByTestId('frozen-load-as-code-export'));
    expect(exportMutation.mutate).toHaveBeenCalledTimes(1);
  });

  it('shows nothing while no dataset is frozen, and the reason a dataset could not be read', () => {
    query = answered({ missing: 'dataset' });
    const { container, rerender } = render(<FrozenAsCode testId="frozen-extract-as-code" />);
    expect(container.textContent).toBe('');

    query = { ...answered(null), error: 'The manifest of the dataset stamps no version.' };
    rerender(<FrozenAsCode testId="frozen-extract-as-code" />);
    expect(screen.getByTestId('frozen-extract-as-code-error').textContent).toContain(
      'stamps no version',
    );
  });
});
