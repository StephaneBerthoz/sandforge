import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { BUILTIN_FORGE_TEMPLATES } from '@sandforge/shared';
import type { ForgeTemplate } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ForgeTemplatePanel } from './ForgeTemplatePanel';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import type { TemplateFileRefusal } from './forgeTemplateFile';
import { readTemplateFile } from './forgeTemplateRead';
import type { ForgeTemplatesManager } from './useForgeTemplates';
import { useAnonymizationModeStore } from '../../stores/useAnonymizationModeStore';

const SAVED: ForgeTemplate = {
  id: 'tpl-1',
  name: 'Open cases',
  description: '',
  config: {
    inputMode: 'soql',
    soqlQuery: "SELECT Id FROM Case WHERE Status = 'New'",
    depth: 'direct',
    anonymizePII: false,
    skipEmpty: false,
    batchSize: 'auto',
  },
  objectCount: 3,
  recordCount: 40,
  createdAt: '2026-09-01T08:00:00.000Z',
  lastUsedAt: '2026-09-01T08:00:00.000Z',
};

function manager(overrides: Partial<ForgeTemplatesManager> = {}): ForgeTemplatesManager {
  return {
    templates: [SAVED],
    loadError: null,
    importNotMerged: null,
    editingTemplateId: null,
    editName: '',
    setEditName: vi.fn(),
    editDescription: '',
    setEditDescription: vi.fn(),
    handleStartEdit: vi.fn(),
    handleSaveEdit: vi.fn(),
    handleCancelEdit: vi.fn(),
    saving: false,
    saveError: null,
    deleteConfirmId: null,
    requestDeleteTemplate: vi.fn(),
    cancelDeleteTemplate: vi.fn(),
    handleDeleteTemplate: vi.fn(),
    deleteError: null,
    exportTemplate: vi.fn(),
    importTemplateFile: vi.fn(),
    importRefused: null,
    importError: null,
    imported: null,
    ...overrides,
  };
}

function renderPanel(m: ForgeTemplatesManager, selectedTemplate = '') {
  const onSelectTemplate = vi.fn();
  const onApplyTemplate = vi.fn().mockReturnValue('none');
  render(
    <ForgeTemplatePanel
      manager={m}
      selectedTemplate={selectedTemplate}
      onSelectTemplate={onSelectTemplate}
      onApplyTemplate={onApplyTemplate}
      orgs={[]}
    />,
  );
  return { onSelectTemplate, onApplyTemplate };
}

describe('ForgeTemplatePanel', () => {
  describe('starter templates', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('says each starter template, and its cap, in the language the panel is set to', async () => {
      // Their names, descriptions and "≤ 50/obj" were the shared module's
      // English in every language.
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      renderPanel(manager());

      const caseWorkflow = screen.getByTestId('forge-template-builtin-builtin:case-workflow');
      expect(caseWorkflow.textContent).toContain(fr.forge.starter.caseWorkflow.name);
      expect(caseWorkflow.textContent).toContain(fr.forge.starter.caseWorkflow.description);
      expect(caseWorkflow.textContent).not.toContain('Case Workflow');
      expect(screen.getByTestId('forge-template-cap-builtin:case-workflow').textContent).toBe(
        '≤ 50 / objet',
      );
      const account = screen.getByTestId('forge-template-builtin-builtin:account-360');
      expect(account.textContent).toContain(fr.forge.starter.account360.description);
    });

    it('promises no CaseHistory from Case Workflow, whose objects leave it out', () => {
      renderPanel(manager());
      const caseWorkflow = screen.getByTestId('forge-template-builtin-builtin:case-workflow');
      expect(caseWorkflow.textContent).not.toContain('CaseHistory');
      expect(caseWorkflow.textContent).toContain('field history is not copied');
    });
  });

  it('marks which starter template is selected, for a screen reader too', () => {
    const starter = BUILTIN_FORGE_TEMPLATES[0];
    const { onSelectTemplate } = renderPanel(manager(), starter.id);

    const button = screen.getByTestId(`forge-template-builtin-${starter.id}`);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(onSelectTemplate).toHaveBeenCalledWith(starter.id);
  });

  it('applies a saved template, and says so without naming a target it does not have', () => {
    const { onApplyTemplate } = renderPanel(manager());

    fireEvent.click(screen.getByTestId('forge-template-apply-tpl-1'));

    expect(onApplyTemplate).toHaveBeenCalledWith(SAVED);
    expect(screen.getByTestId('forge-template-applied').textContent).toBe(
      i18n.t('forge.savedTemplate.applied', { name: 'Open cases' }),
    );
  });

  describe('while everything is anonymized by default', () => {
    afterEach(() => {
      useAnonymizationModeStore.setState({ setting: undefined });
    });

    const LISTING: ForgeTemplate = {
      ...SAVED,
      config: { ...SAVED.config, anonymizePII: true },
      anonymization: { rules: {}, fields: [{ objectApiName: 'Case', fieldNames: ['Subject'] }] },
    };
    const said = (template: ForgeTemplate): string | null => {
      const { unmount } = render(
        <ForgeTemplatePanel
          manager={manager({ templates: [template] })}
          selectedTemplate=""
          onSelectTemplate={vi.fn()}
          onApplyTemplate={vi.fn().mockReturnValue('none')}
          orgs={[]}
        />,
      );
      fireEvent.click(screen.getByTestId('forge-template-apply-tpl-1'));
      const text = screen.getByTestId('forge-template-applied').textContent;
      unmount();
      return text;
    };

    it('says that the fields a template of the mode standard lists are set aside', () => {
      const aside = i18n.t('forge.savedTemplate.fieldsSetAside');
      expect(said(LISTING)).not.toContain(aside);

      useAnonymizationModeStore.setState({ setting: 'everything' });
      expect(said(LISTING)).toContain(aside);
      const everything = { ...LISTING.config, anonymizationMode: 'everything' as const };
      const fields = [{ objectApiName: 'Case', fieldNames: ['Subject'], asRead: [] }];
      expect(
        said({ ...LISTING, config: everything, anonymization: { rules: {}, fields } }),
      ).not.toContain(aside);
      // Saved in that mode by a version that did not say what its run left.
      expect(said({ ...LISTING, config: everything })).toContain(aside);
      // One that does not anonymize leaves the switch off: nothing is replaced for it to say.
      expect(said({ ...LISTING, config: SAVED.config })).not.toContain(aside);
    });

    it('says in either mode that a template names no personal field', () => {
      const none = i18n.t('forge.savedTemplate.namesNone');
      const fields = [{ objectApiName: 'Case', fieldNames: [] }];
      const naming = { ...LISTING, anonymization: { rules: {}, fields } };
      expect(said(LISTING)).not.toContain(none);
      expect(said(naming)).toContain(none);

      useAnonymizationModeStore.setState({ setting: 'everything' });
      expect(said(naming)).toContain(none);
      expect(said({ ...naming, config: SAVED.config })).not.toContain(none);
    });
  });

  it('labels the rename fields and says why a rename failed', () => {
    renderPanel(
      manager({
        editingTemplateId: 'tpl-1',
        editName: 'Open cases',
        saveError: 'EROFS: read-only file system',
      }),
    );

    expect(screen.getByLabelText(i18n.t('forge.templateName'))).toBeDefined();
    expect(screen.getByLabelText(i18n.t('forge.templateDescription'))).toBeDefined();
    expect(screen.getByTestId('forge-template-save-error').textContent).toBe(
      i18n.t('forge.savedTemplate.saveFailed', { message: 'EROFS: read-only file system' }),
    );
  });

  it('holds the rename while its name is empty or a save is in flight', () => {
    const { unmount } = render(
      <ForgeTemplatePanel
        manager={manager({ editingTemplateId: 'tpl-1', editName: '  ' })}
        selectedTemplate=""
        onSelectTemplate={vi.fn()}
        onApplyTemplate={vi.fn()}
        orgs={[]}
      />,
    );
    expect((screen.getByTestId('forge-template-edit-save') as HTMLButtonElement).disabled).toBe(
      true,
    );
    unmount();

    // The save that Enter started keeps the keyboard, and starts no other.
    const handleSaveEdit = vi.fn();
    renderPanel(
      manager({ editingTemplateId: 'tpl-1', editName: 'Open cases', saving: true, handleSaveEdit }),
    );
    const saving = screen.getByTestId('forge-template-edit-save');
    pressFromTheKeyboard(saving);
    expect(handleSaveEdit).not.toHaveBeenCalled();
    expect(saving.getAttribute('aria-busy')).toBe('true');
    expect(keyboardOn()).toBe('forge-template-edit-save');
  });

  it('says why a delete failed, and when the list could not be loaded', () => {
    renderPanel(
      manager({
        templates: [],
        deleteError: 'EACCES: permission denied',
        loadError: 'timed out',
      }),
    );

    expect(screen.getByTestId('forge-template-delete-error').textContent).toBe(
      i18n.t('forge.savedTemplate.deleteFailed', { message: 'EACCES: permission denied' }),
    );
    expect(screen.getByTestId('forge-templates-load-error').textContent).toBe(
      i18n.t('forge.savedTemplate.loadFailed'),
    );
  });

  it('says why the templates imported for the workspace are not listed, beside the ones that are', () => {
    renderPanel(manager({ importNotMerged: 'EROFS: read-only file system' }));

    expect(screen.getByTestId('forge-templates-import-not-merged').textContent).toBe(
      i18n.t('forge.savedTemplate.importNotMerged', { message: 'EROFS: read-only file system' }),
    );
    expect(screen.getByTestId('forge-template-tpl-1')).toBeTruthy();
    expect(screen.queryByTestId('forge-templates-load-error')).toBeNull();
  });

  describe('a template as a file', () => {
    it('exports a saved template from its row, named for a screen reader', () => {
      const m = manager();
      renderPanel(m);
      const exportButton = screen.getByTestId('forge-template-export-tpl-1');

      expect(exportButton.getAttribute('aria-label')).toBe('Export Open cases to a file');
      fireEvent.click(exportButton);
      expect(m.exportTemplate).toHaveBeenCalledWith(SAVED);
    });

    it('hands the file picked to the import, with the reader of the template schema the tab brings', () => {
      const m = manager();
      renderPanel(m);
      const picked = new File(['{}'], 'shared.json', { type: 'application/json' });

      fireEvent.change(screen.getByTestId('forge-template-import-file'), {
        target: { files: [picked] },
      });
      expect(m.importTemplateFile).toHaveBeenCalledWith(picked, readTemplateFile);
    });

    it('says why a file was refused, naming the part the schema refused', () => {
      renderPanel(manager({ importRefused: { reason: 'not_template', where: 'config.depth' } }));
      expect(screen.getByTestId('forge-template-import-refused').textContent).toBe(
        'This file is not a SandForge template: config.depth is missing or not valid.',
      );
    });

    it('says what each refusal is', () => {
      const { unmount } = render(
        <ForgeTemplatePanel
          manager={manager({ importRefused: { reason: 'not_json' } })}
          selectedTemplate=""
          onSelectTemplate={vi.fn()}
          onApplyTemplate={vi.fn()}
          orgs={[]}
        />,
      );
      expect(screen.getByTestId('forge-template-import-refused').textContent).toBe(
        'This file is not JSON: it holds no template.',
      );
      unmount();
      renderPanel(manager({ importRefused: { reason: 'not_template', where: '' } }));
      expect(screen.getByTestId('forge-template-import-refused').textContent).toBe(
        'This file does not hold a template.',
      );
    });

    it.each<
      [string, Omit<Extract<TemplateFileRefusal, { reason: 'unread_key' }>, 'reason'>, string]
    >([
      [
        'the key that was meant',
        { where: 'config.excludeObjects', meant: 'excludedObjects' },
        'This file has a key no clone reads, config.excludeObjects: write excludedObjects in its place, or take it out.',
      ],
      [
        'the key it goes inside',
        { where: 'maxNodes', goesIn: 'config' },
        'This file has a key no clone reads where it stands, maxNodes: write it inside config, or take it out.',
      ],
      [
        'the key alone',
        { where: 'config.wzx' },
        'This file has a key no clone reads, config.wzx: take it out, or start its name with _ to keep it as a note.',
      ],
    ])('says of a key no clone reads what to do with it: %s', (_what, refusal, words) => {
      renderPanel(manager({ importRefused: { reason: 'unread_key', ...refusal } }));

      expect(screen.getByTestId('forge-template-import-refused').textContent).toBe(words);
    });

    it('says a template was imported, or why the extension did not keep it', () => {
      const { unmount } = render(
        <ForgeTemplatePanel
          manager={manager({ imported: SAVED })}
          selectedTemplate=""
          onSelectTemplate={vi.fn()}
          onApplyTemplate={vi.fn()}
          orgs={[]}
        />,
      );
      expect(screen.getByTestId('forge-template-imported').textContent).toBe(
        '“Open cases” imported: it is listed under Your templates.',
      );
      unmount();
      renderPanel(manager({ importError: 'EROFS: read-only file system' }));
      expect(screen.getByTestId('forge-template-import-error').textContent).toBe(
        'The template was not imported: EROFS: read-only file system',
      );
    });
  });
});
