import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../i18n';
import en from '../../i18n/locales/en.json';
import { KeepContactPointsOption } from './KeepContactPointsOption';

describe('KeepContactPointsOption', () => {
  it('is off unless ticked, and says under it what the run does while it is', () => {
    const onChange = vi.fn();
    render(
      <KeepContactPointsOption
        checked={false}
        onChange={onChange}
        hint="Off, the run writes every address under .invalid."
        testId="run-keep"
        containerTestId="run-contact-points"
      />,
    );

    const box = screen.getByRole('checkbox', { name: en.runResults.contactPoints.keep });
    expect((box as HTMLInputElement).checked).toBe(false);
    const hint = screen.getByText('Off, the run writes every address under .invalid.');
    expect(box.getAttribute('aria-describedby')).toBe(hint.id);
    expect(screen.queryByTestId('run-keep-warning')).toBeNull();
    expect(screen.getByTestId('run-contact-points')).toBeDefined();

    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('once ticked, warns that the target org may reach real people, the box described by the warning', () => {
    render(
      <KeepContactPointsOption
        checked
        onChange={vi.fn()}
        hint="Off, the run writes every address under .invalid."
        testId="run-keep"
        containerTestId="run-contact-points"
      />,
    );

    const warning = screen.getByTestId('run-keep-warning');
    expect(warning.getAttribute('role')).toBe('alert');
    expect(warning.textContent).toBe(en.runResults.contactPoints.keepWarning);
    expect(screen.getByTestId('run-keep').getAttribute('aria-describedby')).toBe(warning.id);
    expect(screen.queryByText('Off, the run writes every address under .invalid.')).toBeNull();
  });

  it('warns in the words it is given, where the run copies no source', () => {
    render(
      <KeepContactPointsOption
        checked
        onChange={vi.fn()}
        hint="Off."
        warning="The addresses of the template will be written."
        testId="run-keep"
        containerTestId="run-contact-points"
      />,
    );

    expect(screen.getByTestId('run-keep-warning').textContent).toBe(
      'The addresses of the template will be written.',
    );
  });
});
