import type { HandlerDeps, DomainHandler, InboundRequest } from './HandlerTypes.js';
import { buildResponse } from './HandlerTypes.js';
import { OnboardingService } from '../../core/onboarding/OnboardingService.js';
import { sfChildEnv } from '../../core/connection/sfEnvironment.js';

/** Message types handled by ReportHandler. */
const REPORT_TYPES = new Set(['report:context', 'report:review:claim']);

/**
 * How long `sf --version` may take: on a managed laptop it took 13 s started
 * by the editor, as the connection's own check found.
 */
const SF_VERSION_TIMEOUT_MS = 30_000;

/** The systems the bug form lists, by the platform Node names. */
const FORM_SYSTEMS: Readonly<Record<string, 'Windows' | 'macOS' | 'Linux'>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

/**
 * The line `sf --version` prints of the CLI: its name and version first. The
 * panel checks the whole of it against the form's shape before it uses it.
 */
const SF_CLI_LINE = /^@salesforce\/cli\/\d[\w .-]{0,100}$/;

/** The global state slice the review's ask is recorded in. */
type GlobalStateSlice = ConstructorParameters<typeof OnboardingService>[0];

/** What the handler reads of the host, given in tests. */
export interface ReportHostFacts {
  /** The platform the extension host runs on, as Node names it. */
  platform: string;
  /** VS Code's version. */
  editorVersion: () => Promise<string | undefined>;
  /** The extension's version, recorded as the one that asked for the review. */
  extensionVersion: () => string | undefined;
  /** What `sf --version` printed, or undefined when it did not answer. */
  sfVersionOutput: () => Promise<string | undefined>;
  /** Where the review's ask is recorded on the machine; undefined when nowhere. */
  globalState: () => GlobalStateSlice | undefined;
}

/** What `sf --version` prints, run as every `sf` of the extension runs. */
async function readSfVersionOutput(): Promise<string | undefined> {
  const { exec } = await import('child_process');
  const { promisify } = await import('util');
  try {
    const { stdout } = await promisify(exec)('sf --version', {
      timeout: SF_VERSION_TIMEOUT_MS,
      windowsHide: true,
      env: sfChildEnv(),
    });
    return String(stdout);
  } catch {
    return undefined;
  }
}

/** The host as the extension runs in it, VS Code's API loaded on first use. */
function hostFactsOf(deps: HandlerDeps): ReportHostFacts {
  return {
    platform: process.platform,
    editorVersion: async () => {
      try {
        const vscode = await import('vscode');
        return vscode.version;
      } catch {
        return undefined;
      }
    },
    extensionVersion: () => {
      const version: unknown = deps.services?.context.extension.packageJSON?.version;
      return typeof version === 'string' ? version : undefined;
    },
    sfVersionOutput: readSfVersionOutput,
    globalState: () => deps.services?.context.globalState,
  };
}

/**
 * What a run's "Report this run" link and the one review line read of the
 * extension host.
 *
 * `report:context` says VS Code's version, the system the host runs on and
 * the CLI's version, which the bug form asks for and a person had to look
 * up. Nothing of an org, a path or a user: the panel checks each field
 * against the form's own list or shape again before it puts it in the
 * address, and the address is only opened, never sent.
 *
 * `report:review:claim` answers yes once on the machine — recorded in the
 * global state, which stays on it — and no ever after, from any window.
 */
export class ReportHandler implements DomainHandler {
  private readonly facts: ReportHostFacts;
  private sfLine: Promise<string | undefined> | undefined;
  private onboarding: OnboardingService | undefined;

  /**
   * @param deps - Injected handler dependencies.
   * @param facts - What is read of the host; the running host's by default.
   */
  constructor(
    private readonly deps: HandlerDeps,
    facts?: Partial<ReportHostFacts>,
  ) {
    this.facts = { ...hostFactsOf(deps), ...facts };
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!REPORT_TYPES.has(msg.type)) return false;
    if (msg.type === 'report:context') await this.handleContext(msg);
    else await this.handleReviewClaim(msg);
    return true;
  }

  /**
   * The CLI's line, read once for the window: a report shown after each
   * failed run would start a process each time.
   */
  private cliLine(): Promise<string | undefined> {
    this.sfLine ??= this.facts.sfVersionOutput().then(
      (output) =>
        output
          ?.split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => SF_CLI_LINE.test(line)),
      () => undefined,
    );
    return this.sfLine;
  }

  private async handleContext(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    const [vscode, sfcli] = await Promise.all([
      this.facts.editorVersion().catch(() => undefined),
      this.cliLine(),
    ]);
    const os = FORM_SYSTEMS[this.facts.platform];
    const response = buildResponse(this.deps, msg, 'report:context:response', {
      ...(vscode ? { vscode } : {}),
      ...(os ? { os } : {}),
      ...(sfcli ? { sfcli } : {}),
    });
    this.deps.broker.replyToRequester(response);
    this.deps.log(`[TX] ${response.type} id=${response.id}`);
  }

  private async handleReviewClaim(msg: InboundRequest): Promise<void> {
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (!this.onboarding) {
      const state = this.facts.globalState();
      this.onboarding = state ? new OnboardingService(state) : undefined;
    }
    const offer = this.onboarding
      ? await this.onboarding.claimReviewOffer(this.facts.extensionVersion() ?? 'unknown')
      : false;
    const response = buildResponse(this.deps, msg, 'report:review:claim:response', { offer });
    this.deps.broker.replyToRequester(response);
    this.deps.log(`[TX] ${response.type} id=${response.id} offer=${String(offer)}`);
  }
}
