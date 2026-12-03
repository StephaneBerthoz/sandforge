import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { developerOrg } from '../Checkpoint/testing/checkpointFixtures';

/** What the host answers `config:env-files` with, and what the tile asked. */
const answer = vi.hoisted(() => ({ files: null as string[] | null, asked: [] as string[] }));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (requestType: string) => {
    answer.asked.push(requestType);
    return {
      data: answer.files === null ? null : { files: answer.files },
      loading: false,
      error: null,
      refetch: vi.fn(),
    };
  },
}));

import { EnvFileTile } from './EnvFileTile';

beforeEach(() => {
  answer.files = null;
  answer.asked.length = 0;
});

describe('EnvFileTile', () => {
  it('draws nothing while the workspace holds no sandforge.yaml, or has not answered', () => {
    const { container, rerender } = render(<EnvFileTile org={developerOrg()} />);
    expect(container.textContent).toBe('');
    answer.files = [];
    rerender(<EnvFileTile org={developerOrg()} />);
    expect(container.textContent).toBe('');
    expect(answer.asked).toContain('config:env-files');
  });

  it('gives the line that plans the file at the root on the selected org, by its alias', () => {
    answer.files = ['sandforge.yaml'];
    render(<EnvFileTile org={developerOrg()} />);
    expect(screen.getByTestId('env-file-tile-line').textContent).toBe(
      'npx sandforge env plan --org DEV-SB',
    );
    expect(screen.getByTestId('env-file-tile-text').textContent).toContain('DEV-SB');
  });

  it('names an org with no alias of its own by its name, and <alias> on the line, never by the username', () => {
    // The registry keeps the username as the alias of an org the CLI holds
    // with none: Home printed the person's login in the sentence and the line.
    answer.files = ['sandforge.yaml'];
    const org = developerOrg({
      alias: 'someone@example.com',
      username: 'someone@example.com',
      organizationName: 'Example Workspace',
    });
    const { container } = render(<EnvFileTile org={org} />);
    expect(screen.getByTestId('env-file-tile-text').textContent).toContain('Example Workspace');
    expect(screen.getByTestId('env-file-tile-line').textContent).toBe(
      'npx sandforge env plan --org "<alias>"',
    );
    const note = screen.getByTestId('env-file-tile-no-alias').textContent ?? '';
    expect(note).toContain('Example Workspace');
    expect(note).toContain('sf alias set <alias>=<username>');
    expect(container.textContent).not.toContain('someone@example.com');
  });

  it('says nothing of an alias for an org that has one of its own', () => {
    answer.files = ['sandforge.yaml'];
    render(<EnvFileTile org={developerOrg()} />);
    expect(screen.queryByTestId('env-file-tile-no-alias')).toBeNull();
  });

  it('names a file that is not at the root, and validates it when no org is selected', () => {
    answer.files = ['tests/e2e/sandforge.yaml'];
    render(<EnvFileTile org={undefined} />);
    expect(screen.getByTestId('env-file-tile-line').textContent).toBe(
      'npx sandforge env validate --file tests/e2e/sandforge.yaml',
    );
  });
});
