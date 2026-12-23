import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '../../i18n';
import { AdminCopy } from './AdminCopy';

describe('AdminCopy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copies the list as given, and says so once the host took it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<AdminCopy text={'Heading\n- a step'} testId="admin-copy" />);

    expect(screen.getByTestId('admin-copy').textContent).toBe("Copy for the target's admin");
    await act(async () => {
      fireEvent.click(screen.getByTestId('admin-copy'));
    });

    expect(writeText).toHaveBeenCalledWith('Heading\n- a step');
    expect(screen.getByTestId('admin-copy-copied').textContent).toBe('Copied');
  });

  it('claims no copy the host refused', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    render(<AdminCopy text="x" testId="admin-copy" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('admin-copy'));
    });

    expect(screen.getByTestId('admin-copy-copied').textContent).toBe('');
  });

  it('says it copied under the status id it is given', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(<AdminCopy text="x" testId="gaps-admin-copy" statusTestId="gaps-admin-copied" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('gaps-admin-copy'));
    });

    expect(screen.getByTestId('gaps-admin-copied').textContent).toBe('Copied');
    expect(screen.queryByTestId('gaps-admin-copy-copied')).toBeNull();
  });

  it('names its button apart from others of the same words, when given the words for that', () => {
    render(
      <AdminCopy
        text="x"
        testId="link"
        labelKey="seed.gallery.copyLink"
        namedKey="seed.gallery.copyLinkNamed"
        labelValues={{ name: 'CRM Starter' }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Copy link: CRM Starter' }).textContent).toBe(
      'Copy link',
    );
  });

  it('says it copied in the words it is given for that', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    render(
      <AdminCopy text="x" testId="env" labelKey="home.envFile.copy" copiedKey="asCode.copied" />,
    );

    expect(screen.getByTestId('env').textContent).toBe('Copy the command line');
    await act(async () => {
      fireEvent.click(screen.getByTestId('env'));
    });
    expect(screen.getByTestId('env-copied').textContent).toBe('Copied');
  });

  it('says the words it is given', () => {
    render(<AdminCopy text="x" testId="admin-copy" labelKey="forgeRun.review.leftOutAdmin.copy" />);

    expect(screen.getByTestId('admin-copy').textContent).toBe('Copy the changes for the admins');
  });

  it('gives its words what they name', () => {
    render(
      <AdminCopy
        text="x"
        testId="admin-copy"
        labelKey="autopilot.step2.copyForAdmin"
        labelValues={{ objects: 3 }}
      />,
    );

    expect(screen.getByTestId('admin-copy').textContent).toBe(
      "Copy for the target's admin what the objects shown need (3)",
    );
  });
});
