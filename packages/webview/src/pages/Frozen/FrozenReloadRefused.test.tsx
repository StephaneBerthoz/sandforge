import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { FrozenReloadRefused } from './FrozenReloadRefused';

/** The extension's refusal, as it words it: the records left, per object, and why. */
const WHY =
  'A removal of the loads this reload replaces would leave 2 of their records in the org — ' +
  "Contact (2: 1 changed since the load, 1 out of the user's sight): loaded again, the " +
  'dataset would stand beside them. Nothing was written.';

function refused(over: Partial<Parameters<typeof FrozenReloadRefused>[0]> = {}) {
  const onTakeBackLeaving = vi.fn();
  const onTakeBack = vi.fn();
  const onCancel = vi.fn();
  render(
    <FrozenReloadRefused
      message={WHY}
      org="DEV-SANDBOX"
      canTakeBack
      onTakeBackLeaving={onTakeBackLeaving}
      onTakeBack={onTakeBack}
      onCancel={onCancel}
      {...over}
    />,
  );
  return { onTakeBackLeaving, onTakeBack, onCancel };
}

describe('FrozenReloadRefused', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says the reload wrote nothing, then why in the extension’s own words, announced as it appears', () => {
    refused();

    const alert = screen.getByRole('alert');
    expect(alert.querySelector('h3')?.textContent).toBe(
      'Reload refused: nothing was written to DEV-SANDBOX',
    );
    expect(screen.getByTestId('frozen-reload-refused-why').textContent).toBe(WHY);
    // The section is named by its heading.
    expect(screen.getByRole('region', { name: /Reload refused/ })).toBeTruthy();
  });

  it('offers first to take the load back leaving those records, then with them and what was added under them, or to cancel', () => {
    const { onTakeBackLeaving, onTakeBack, onCancel } = refused();

    // A reload is refused too for a contact made by hand under one of the
    // load's accounts: the second removal takes it along, the first leaves it.
    expect(screen.getByTestId('frozen-reload-refused-way-out').textContent).toBe(
      "To delete nothing of anyone's, delete the load's records but these: they stay in DEV-SANDBOX, with what was changed and added since. Then untick “Reload without refresh” and load the dataset: it stands beside them. Or delete them with the rest of the load: its records go to the recycle bin of DEV-SANDBOX, the ones changed since, and what was added under them since, included — on a shared sandbox, someone else's work. Then load the dataset again. Either way, nothing is deleted until you type the org's name. Or cancel, and nothing changes.",
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      "Delete the load's records but these…",
      "Delete the load's records with these…",
      'Cancel',
    ]);
    fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
    expect(onTakeBackLeaving).toHaveBeenCalledTimes(1);
    expect(onTakeBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frozen-reload-take-back'));
    expect(onTakeBack).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('frozen-reload-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('offers only to cancel a reload whose load cannot be taken back from here', () => {
    refused({ canTakeBack: false });

    expect(screen.queryByTestId('frozen-reload-take-back')).toBeNull();
    expect(screen.queryByTestId('frozen-reload-take-back-leaving')).toBeNull();
    expect(screen.getByTestId('frozen-reload-refused-way-out').textContent).toContain(
      'cannot be deleted from here',
    );
    expect(screen.getByTestId('frozen-reload-cancel').textContent).toBe('Cancel');
  });

  it('says it in the language the panel is set to, the extension’s words as they came', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    refused();

    expect(screen.getByRole('heading').textContent).toBe(
      "Rechargement refusé : rien n'a été écrit dans DEV-SANDBOX",
    );
    expect(screen.getByTestId('frozen-reload-take-back').textContent).toBe(
      'Supprimer les enregistrements du chargement avec ceux-ci…',
    );
    expect(screen.getByTestId('frozen-reload-refused-why').textContent).toBe(WHY);
  });
});
