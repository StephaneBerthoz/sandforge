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

  it('names a file that is not at the root, and validates it when no org is selected', () => {
    answer.files = ['tests/e2e/sandforge.yaml'];
    render(<EnvFileTile org={undefined} />);
    expect(screen.getByTestId('env-file-tile-line').textContent).toBe(
      'npx sandforge env validate --file tests/e2e/sandforge.yaml',
    );
  });
});
