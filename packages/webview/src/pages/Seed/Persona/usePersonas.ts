import { useState, useCallback, useEffect, useMemo } from 'react';
import { useBridgeQuery } from '../../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../../hooks/useBridgeMutation';
import type { PersonaMsg, PersonaFieldPatternMsg } from '@sandforge/shared';

/** How long the AI may take to write a persona before the page gives up on its answer. */
const CREATE_TIMEOUT_MS = 120_000;

/** State and actions for persona management. */
export interface UsePersonasReturn {
  /** List of all personas (built-in + custom), the ones created here among them. */
  personas: PersonaMsg[];
  /** Whether the persona list is loading. */
  loading: boolean;
  /** Error from fetching personas. */
  error: string | null;
  /** Currently selected persona for customization. */
  selectedPersona: PersonaMsg | null;
  /** Currently previewed persona (popover target). */
  previewedPersona: PersonaMsg | null;
  /** Whether a custom persona creation is in progress. */
  isCreating: boolean;
  /** Why no persona was created: the AI off or without a key, or an answer it could not give. */
  createError: string | null;
  /** The code that came with it, when one did. */
  createErrorCode: string | null;
  /** The persona last created, which is the one selected. */
  createdPersona: PersonaMsg | null;
  /** Description text for custom persona creation. */
  customDescription: string;
  /** Select a persona by ID for customization. */
  selectPersona: (id: string) => void;
  /** Open preview for a persona by ID. */
  openPreview: (id: string) => void;
  /** Close the preview popover. */
  closePreview: () => void;
  /** Clear the current selection. */
  clearSelection: () => void;
  /** Update the custom persona description. */
  setCustomDescription: (desc: string) => void;
  /** Create a custom persona from the current description. */
  createCustom: () => void;
  /** Generate 5 sample records from a persona's data patterns. */
  generateSampleRecords: (persona: PersonaMsg) => Record<string, string>[];
  /** Refetch the persona list. */
  refetch: () => void;
}

/**
 * Generate a single field value from a PersonaFieldPattern.
 * Uses the examples array cyclically. No network call.
 */
function generateFieldValue(pattern: PersonaFieldPatternMsg, rowIndex: number): string {
  if (pattern.examples.length === 0) {
    return '';
  }
  return pattern.examples[rowIndex % pattern.examples.length];
}

/**
 * Generate 5 sample records client-side from persona data patterns.
 * Each record maps field names to sample values picked cyclically from examples.
 *
 * @param persona - The persona whose data patterns to use
 * @returns Array of 5 records with field name keys and string values
 */
export function generateSampleRecords(persona: PersonaMsg): Record<string, string>[] {
  const fields = Object.entries(persona.dataPatterns);
  const records: Record<string, string>[] = [];

  for (let i = 0; i < 5; i++) {
    const record: Record<string, string> = {};
    for (const [fieldName, pattern] of fields) {
      record[fieldName] = generateFieldValue(pattern, i);
    }
    records.push(record);
  }

  return records;
}

/**
 * Hook for managing persona list, selection, preview, and custom creation.
 *
 * Fetches the persona list via `seed:list-personas` bridge message on mount.
 * Provides methods to select, preview, and create custom personas.
 */
export function usePersonas(): UsePersonasReturn {
  const query = useBridgeQuery<{ personas: PersonaMsg[] }>('seed:list-personas');
  const createMutation = useBridgeMutation<{
    persona: PersonaMsg;
    success: boolean;
    error?: string;
  }>('seed:create-persona', { timeoutMs: CREATE_TIMEOUT_MS });

  const [selectedPersona, setSelectedPersona] = useState<PersonaMsg | null>(null);
  const [previewedPersona, setPreviewedPersona] = useState<PersonaMsg | null>(null);
  const [customDescription, setCustomDescription] = useState('');
  const [created, setCreated] = useState<readonly PersonaMsg[]>([]);

  const personas = useMemo(() => {
    const listed = query.data?.personas ?? [];
    return [...listed, ...created.filter((mine) => !listed.some(({ id }) => id === mine.id))];
  }, [query.data, created]);

  // The persona the AI wrote joins the list and is the one chosen: its answer
  // was read by nothing, and the list was not asked for again.
  const answer = createMutation.data;
  const createdPersona = answer?.success ? answer.persona : null;
  useEffect(() => {
    if (!createdPersona) return;
    setCreated((before) => [
      ...before.filter(({ id }) => id !== createdPersona.id),
      createdPersona,
    ]);
    setSelectedPersona(createdPersona);
    setCustomDescription('');
  }, [createdPersona]);

  const selectPersona = useCallback(
    (id: string) => {
      const found = personas.find((p) => p.id === id) ?? null;
      setSelectedPersona(found);
    },
    [personas],
  );

  const openPreview = useCallback(
    (id: string) => {
      const found = personas.find((p) => p.id === id) ?? null;
      setPreviewedPersona(found);
    },
    [personas],
  );

  const closePreview = useCallback(() => {
    setPreviewedPersona(null);
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedPersona(null);
  }, []);

  const createCustom = useCallback(() => {
    if (customDescription.trim().length === 0) return;
    createMutation.mutate({ description: customDescription.trim() });
  }, [customDescription, createMutation]);

  const generateSampleRecordsFn = useCallback(
    (persona: PersonaMsg) => generateSampleRecords(persona),
    [],
  );

  return {
    personas,
    loading: query.loading,
    error: query.error,
    selectedPersona,
    previewedPersona,
    isCreating: createMutation.loading,
    createError:
      createMutation.error ?? (answer && !answer.success ? (answer.error ?? null) : null),
    createErrorCode: createMutation.errorCode,
    createdPersona,
    customDescription,
    selectPersona,
    openPreview,
    closePreview,
    clearSelection,
    setCustomDescription,
    createCustom,
    generateSampleRecords: generateSampleRecordsFn,
    refetch: query.refetch,
  };
}
