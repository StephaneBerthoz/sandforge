import { useState, useEffect } from 'react';
import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useBridgeMutation } from '../../hooks/useBridgeMutation';
import { useLatestRef } from '../../hooks/useLatestRef';
import { useMessageListener } from '../../hooks/useMessageBus';
import i18n from '../../i18n';
import { SUPPORTED_LANGUAGES } from '../../i18n';
import type { SupportedLanguage } from '../../i18n';
import type { BaseMessage } from '@sandforge/shared';
import type { SettingsValues } from './SettingsPage';
import { defaultSettings } from './SettingsPage';

/**
 * Single source of truth for the UI language is the `language` key of the
 * VS Code webview state, read by the i18n module at boot and rewritten on
 * every `languageChanged` event. The settings blob persisted through
 * `settings:update` also carries a `language` field with two roles:
 * recovery fallback (a one-shot import in BridgeProvider adopts the blob
 * value when a fresh webview state has none — the state is per-document
 * and dies with the panel) and trailing mirror (rewritten on every save
 * with the LIVE i18n language — see handleSave).
 * At mount the local state mirrors the live i18n language (one-way sync:
 * settings ← webview-state), which eliminates the silent divergence where
 * a stale blob showed one language while the UI rendered another.
 */
function resolveBootLanguage(fallback: SupportedLanguage): SupportedLanguage {
  const current = i18n.language;
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(current)
    ? (current as SupportedLanguage)
    : fallback;
}

/** AI status response shape. */
interface AIStatusResponse {
  enabled: boolean;
  provider: string;
  model: string;
  /** Whether a key is stored, AI on or off. Absent from an older host. */
  hasKey?: boolean;
  /** Whether a failed run sends its error message for a fix suggestion. */
  errorResolution?: boolean;
}

/** What `ai:settings` and `ai:remove-key` answer. */
interface AIWriteResponse {
  success: boolean;
  error?: string;
  /** For `ai:remove-key`: how many conversations went with the key. */
  conversationsDeleted?: number;
}

/** What the Settings page writes through `ai:settings`. */
export interface AISettingsChange {
  enabled?: boolean;
  errorResolution?: boolean;
}

/** Telemetry status response shape (SettingsHandler.handleTelemetryStatus). */
interface TelemetryStatusResponse {
  enabled: boolean;
  eventCount: number;
}

/** Telemetry toggle response shape (SettingsHandler.handleTelemetryToggle). */
interface TelemetryToggleResponse {
  success: boolean;
  enabled: boolean;
  error?: string;
}

/**
 * Short timeout for the telemetry status probe: the Settings tab must fall
 * back to the honest "unavailable" state quickly when the extension does
 * not answer (older backend), instead of spinning for the 30 s default.
 */
const TELEMETRY_STATUS_TIMEOUT_MS = 5_000;

/**
 * Saving a key enables AI in two asynchronous steps host-side: the secret is
 * stored, then `sandforge.ai.enabled` is written, which re-runs the AI
 * composition. The status probe fired the instant the save is acknowledged can
 * therefore still catch the host mid-wiring and answer "disabled"; one deferred
 * re-probe settles the badge instead of leaving it red until a panel reload.
 */
const AI_STATUS_RECHECK_MS = 1_500;

/** Return type for the settings page data hook. */
export interface SettingsPageData {
  /** Current settings state. */
  settings: SettingsValues;
  /** Update a single setting key. */
  updateSetting: <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => void;
  /** Save current settings to the extension. */
  handleSave: () => void;
  /** Whether settings mutation is in flight. */
  saving: boolean;
  /** Why the settings were not kept, when they were not. */
  saveError: string | null;
  /** AI status data (enabled, provider, model). */
  aiStatus: AIStatusResponse | undefined;
  /** AI status loading state. */
  aiStatusLoading: boolean;
  /** AI API key input value. */
  aiApiKey: string;
  /** Set the AI API key input. */
  setAiApiKey: (key: string) => void;
  /** Whether the AI key was recently saved successfully. */
  aiKeySaved: boolean;
  /** Set the AI key saved state. */
  setAiKeySaved: (saved: boolean) => void;
  /**
   * Save an AI API key, which turns AI on. `errorResolution` answers, for the
   * first key, whether failed runs may send their error message.
   */
  saveAiKey: (apiKey: string, errorResolution?: boolean) => void;
  /** Whether the AI key save is in flight. */
  aiKeySaving: boolean;
  /** AI key save error, if any. */
  aiKeyError: string | null;
  /** Turn AI on or off, or the fix suggestions for failed runs. */
  updateAiSettings: (change: AISettingsChange) => void;
  /** Whether an AI settings write is in flight. */
  aiSettingsSaving: boolean;
  /** Why the last AI settings write failed, if it did. */
  aiSettingsError: string | null;
  /** Remove the stored key: AI goes off, and the conversations kept are deleted. */
  removeAiKey: () => void;
  /** Whether the key removal is in flight. */
  aiKeyRemoving: boolean;
  /** How many conversations went with the key just removed; null until one is. */
  aiKeyRemoved: number | null;
  /** Why the key could not be removed, if it could not. */
  aiKeyRemoveError: string | null;
  /** Real telemetry status from the extension, null while unknown. */
  telemetryStatus: TelemetryStatusResponse | null;
  /** Whether the telemetry status query is in flight. */
  telemetryStatusLoading: boolean;
  /** True when the extension did not answer the telemetry status probe. */
  telemetryUnavailable: boolean;
  /** Toggle telemetry on/off (persists `sandforge.telemetry`). */
  toggleTelemetry: () => void;
  /** Whether the telemetry toggle mutation is in flight. */
  telemetryToggling: boolean;
  /** Telemetry toggle error (bridge error or backend refusal), if any. */
  telemetryToggleError: string | null;
}

/**
 * Encapsulates all data-fetching and mutation logic for the Settings page.
 * Separates data concerns from rendering.
 */
export function useSettingsPageData(
  initialSettings?: SettingsValues,
  onSave?: (settings: SettingsValues) => void,
): SettingsPageData {
  const [settings, setSettings] = useState<SettingsValues>(() => {
    if (initialSettings) return initialSettings;
    return { ...defaultSettings, language: resolveBootLanguage(defaultSettings.language) };
  });

  /** Bridge query: load current settings from extension. */
  const settingsQuery = useBridgeQuery<{ settings: SettingsValues }>('settings:get', undefined, {
    responseType: 'settings:response',
    skip: !!initialSettings,
  });

  /** Bridge mutation: save settings to extension. */
  const settingsUpdateMutation = useBridgeMutation<{ success: boolean }>('settings:update', {
    responseType: 'settings:response',
  });

  /**
   * AI status query. The extension also pushes `ai:status:response` with no
   * request behind it whenever the AI wiring changes; taken as the answer, a
   * push landing between a refetch and its reply closed the query and the real
   * reply was dropped.
   */
  const aiStatusQuery = useBridgeQuery<AIStatusResponse>('ai:status', undefined, {
    responseType: 'ai:status:response',
    acceptUncorrelated: false,
  });

  /** AI save key mutation. */
  const aiSaveKeyMutation = useBridgeMutation<{ success: boolean; error?: string }>('ai:save-key', {
    responseType: 'ai:save-key:response',
  });

  /** Turn AI or its fix suggestions on or off. */
  const aiSettingsMutation = useBridgeMutation<AIWriteResponse>('ai:settings', {
    responseType: 'ai:settings:response',
  });

  /** Remove the stored key. */
  const aiRemoveKeyMutation = useBridgeMutation<AIWriteResponse>('ai:remove-key', {
    responseType: 'ai:remove-key:response',
  });

  /** Telemetry status query: real opt-in state + emitted event count. */
  const telemetryStatusQuery = useBridgeQuery<TelemetryStatusResponse>(
    'telemetry:status',
    undefined,
    { timeoutMs: TELEMETRY_STATUS_TIMEOUT_MS },
  );

  /** Telemetry toggle mutation: persists `sandforge.telemetry` globally. */
  const telemetryToggleMutation = useBridgeMutation<TelemetryToggleResponse>('telemetry:toggle');

  const [aiApiKey, setAiApiKey] = useState('');
  const [aiKeySaved, setAiKeySaved] = useState(false);

  /** When AI key is saved, refresh status — twice, see AI_STATUS_RECHECK_MS. */
  const refetchAiStatus = useLatestRef(() => aiStatusQuery.refetch());
  useEffect(() => {
    if (!aiSaveKeyMutation.data?.success) return;
    setAiKeySaved(true);
    setAiApiKey('');
    refetchAiStatus.current();
    const recheck = setTimeout(() => refetchAiStatus.current(), AI_STATUS_RECHECK_MS);
    return () => clearTimeout(recheck);
  }, [aiSaveKeyMutation.data, refetchAiStatus]);

  /**
   * A status with no request behind it says the AI wiring changed, from this
   * page or from another: each panel can show Settings, and one left open went
   * on saying AI was off, with no key, after the key was saved in another. It
   * names neither the key nor the fix suggestions, so the page asks again,
   * unless it is asking: the reply on its way was made after the change.
   */
  useMessageListener<BaseMessage>('ai:status:response', (msg) => {
    if (msg.correlationId === undefined && !aiStatusQuery.loading) refetchAiStatus.current();
  });

  /**
   * After AI or its fix suggestions were switched, or the key removed, the
   * status says where AI stands now: the host sends one of its own, which the
   * query does not take, as it answers no request of it.
   */
  useEffect(() => {
    if (aiSettingsMutation.data || aiRemoveKeyMutation.data) refetchAiStatus.current();
  }, [aiSettingsMutation.data, aiRemoveKeyMutation.data, refetchAiStatus]);

  /** When settings are loaded from extension, update local state. */
  useEffect(() => {
    const loaded = settingsQuery.data?.settings;
    if (!loaded) return;
    // Whitelist known keys only: blobs persisted by older versions may still
    // carry fields that nothing reads anymore (theme, batch sizes, thresholds).
    // Picking known keys avoids re-persisting those zombie fields on next save.
    const known: Partial<SettingsValues> = {};
    for (const key of Object.keys(defaultSettings) as (keyof SettingsValues)[]) {
      // `language` is deliberately NOT read back from the blob here: the
      // webview state is the single source of truth (see resolveBootLanguage),
      // so a stale blob value must not overwrite the live i18n language.
      // (Recovery when the state is EMPTY happens once, earlier, in
      // BridgeProvider via importLanguageFromSettings.)
      if (key === 'language') continue;
      if (key in loaded && typeof loaded[key] === typeof defaultSettings[key]) {
        (known as Record<string, unknown>)[key] = loaded[key];
      }
    }
    setSettings((prev) => ({ ...prev, ...known }));
  }, [settingsQuery.data]);

  /**
   * After a successful toggle, refresh the status so the UI shows the value
   * actually persisted by the extension (and the latest event count).
   */
  const refetchTelemetryStatus = useLatestRef(() => telemetryStatusQuery.refetch());
  useEffect(() => {
    if (telemetryToggleMutation.data?.success) {
      refetchTelemetryStatus.current();
    }
  }, [telemetryToggleMutation.data, refetchTelemetryStatus]);

  const updateSetting = <K extends keyof SettingsValues>(
    key: K,
    value: SettingsValues[K],
  ): void => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = (): void => {
    /*
     * Always persist the LIVE i18n language, never the local snapshot: the
     * local state can lag behind (language changed through the Welcome
     * wizard or recovered from the blob after this page mounted), and
     * writing it back would clobber the user's real choice in the
     * globalState blob — the very value the recovery import relies on.
     */
    const toSave: SettingsValues = {
      ...settings,
      language: resolveBootLanguage(defaultSettings.language),
    };
    settingsUpdateMutation.mutate({
      key: 'settings',
      value: toSave as unknown as Record<string, unknown>,
    });
    onSave?.(toSave);
  };

  const saveAiKey = (apiKey: string, errorResolution?: boolean): void => {
    aiSaveKeyMutation.mutate({
      apiKey,
      ...(errorResolution !== undefined ? { errorResolution } : {}),
    });
  };

  const updateAiSettings = (change: AISettingsChange): void => {
    aiSettingsMutation.mutate({ ...change });
  };

  const removeAiKey = (): void => {
    aiRemoveKeyMutation.mutate({});
  };

  /** What a write answered when it says it did not do it. */
  const refusalOf = (data: AIWriteResponse | null): string | null =>
    data && !data.success ? (data.error ?? null) : null;

  const toggleTelemetry = (): void => {
    telemetryToggleMutation.mutate({ enabled: !(telemetryStatusQuery.data?.enabled ?? false) });
  };

  return {
    settings,
    updateSetting,
    handleSave,
    saving: settingsUpdateMutation.loading,
    saveError: settingsUpdateMutation.error,
    aiStatus: aiStatusQuery.data ?? undefined,
    aiStatusLoading: aiStatusQuery.loading,
    aiApiKey,
    setAiApiKey,
    aiKeySaved,
    setAiKeySaved,
    saveAiKey,
    aiKeySaving: aiSaveKeyMutation.loading,
    aiKeyError: aiSaveKeyMutation.error,
    updateAiSettings,
    aiSettingsSaving: aiSettingsMutation.loading,
    aiSettingsError: aiSettingsMutation.error ?? refusalOf(aiSettingsMutation.data),
    removeAiKey,
    aiKeyRemoving: aiRemoveKeyMutation.loading,
    aiKeyRemoved: aiRemoveKeyMutation.data?.success
      ? (aiRemoveKeyMutation.data.conversationsDeleted ?? 0)
      : null,
    aiKeyRemoveError: aiRemoveKeyMutation.error ?? refusalOf(aiRemoveKeyMutation.data),
    telemetryStatus: telemetryStatusQuery.data,
    telemetryStatusLoading: telemetryStatusQuery.loading,
    telemetryUnavailable: telemetryStatusQuery.error != null,
    toggleTelemetry,
    telemetryToggling: telemetryToggleMutation.loading,
    telemetryToggleError:
      telemetryToggleMutation.error ??
      (telemetryToggleMutation.data && !telemetryToggleMutation.data.success
        ? (telemetryToggleMutation.data.error ?? null)
        : null),
  };
}
