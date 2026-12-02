import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MASKING_TEMPLATE_FILE_MAX_CHARS,
  maskingTemplateFileName,
  maskingTemplateFileText,
} from '@sandforge/shared';
import type {
  AnonymizationTemplateImportResponse,
  ListedAnonymizationTemplate,
} from '@sandforge/shared';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useFileSave } from '../../hooks/useFileSave';
import { Button } from '../../components/ui/Button';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { formatNumber } from '../../utils/formatters';

/** What the host answers an import with. */
type Imported = AnonymizationTemplateImportResponse['payload'];

/** The text of a file the user picked. */
function fileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsText(file);
  });
}

/**
 * Export…: the template on screen written to a JSON file through the Save
 * dialog, `{ "name", "rules" }`, each rule its field, its method and that
 * method's setting, and no salt. `sandforge dataops --rules` takes the file as
 * it is, and Import reads it back.
 */
export const TemplateExportButton: React.FC<{ template: ListedAnonymizationTemplate }> = ({
  template,
}) => {
  const { t } = useTranslation();
  const { save, saving } = useFileSave();
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={() =>
        save(maskingTemplateFileName(template.name), maskingTemplateFileText(template), ['json'])
      }
      loading={saving}
      data-testid="template-export-btn"
    >
      {t('dataops.templateLibrary.file.export')}
    </Button>
  );
};

/** TemplateImportButton props. */
export interface TemplateImportButtonProps {
  /** A template imported: the page lists it and picks it. */
  onImported: (imported: Imported) => void;
}

/**
 * Import…: a template file read from disk and saved as a template of the
 * user's, held to what the editor saves. A refusal names each rule the file
 * holds wrong; a name another template goes by is numbered, and the page says
 * the name the file gave.
 */
export const TemplateImportButton: React.FC<TemplateImportButtonProps> = ({ onImported }) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  /** Why the file picked was not sent: too large, or unreadable. */
  const [notRead, setNotRead] = useState<string | null>(null);
  const imported = useBridgeMutation<Imported>('dataops:anonymization-template:import', {
    responseType: 'dataops:anonymization-template:import:response',
    errorType: 'dataops:error',
  });

  // Each answer is taken up once.
  const taken = useRef<Imported | null>(null);
  const answer = imported.data;
  useEffect(() => {
    if (!answer || taken.current === answer) return;
    taken.current = answer;
    onImported(answer);
  }, [answer, onImported]);

  const read = (file: File): void => {
    setNotRead(null);
    if (file.size > MASKING_TEMPLATE_FILE_MAX_CHARS) {
      setNotRead(
        t('dataops.templateLibrary.file.tooLarge', {
          name: file.name,
          max: formatNumber(MASKING_TEMPLATE_FILE_MAX_CHARS),
        }),
      );
      return;
    }
    fileText(file).then(
      (content) => imported.mutate({ fileName: file.name, content }),
      () => setNotRead(t('dataops.templateLibrary.file.unreadable', { name: file.name })),
    );
  };

  const refusal = notRead ?? imported.error;
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => input.current?.click()}
        loading={imported.loading}
        data-testid="template-import-btn"
      >
        {t('dataops.templateLibrary.file.import')}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        className="hidden"
        tabIndex={-1}
        data-testid="template-import-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) read(file);
          // The same file picked again is read again.
          e.target.value = '';
        }}
      />
      {refusal && (
        <div className="basis-full">
          <ErrorBanner
            message={refusal}
            code={notRead ? null : imported.errorCode}
            data-testid="template-import-error"
          />
        </div>
      )}
    </>
  );
};
