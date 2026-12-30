import type { ListedAnonymizationTemplate } from '@sandforge/shared';
import { objectsOfRules } from '@sandforge/shared';

import type { DomainHandler, HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { buildResponse, sendHandlerError } from './HandlerTypes.js';
import { refusesNeverMasked } from './neverMaskedAnswer.js';
import {
  anonymizationTemplateImportPayloadSchema,
  dataOpsAnonymizeGapsPayloadSchema,
  validatePayload,
} from '../validatePayload.js';
import { ANONYMIZATION_TEMPLATES } from '../templates/anonymizationTemplates.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import { AnonymizationTemplateStore } from '../../modules/dataops/AnonymizationTemplateStore.js';
import { readTemplateGaps } from '../../modules/dataops/maskingTemplateGaps.js';
import {
  freeTemplateName,
  problemsText,
  readTemplateFile,
} from '../../modules/dataops/maskingTemplateImport.js';
import { orgSession } from '../../modules/dataops/RecordRemoval.js';

/** Message types handled by DataOpsTemplateHandler. */
const TEMPLATE_TYPES = new Set(['dataops:anonymize:gaps', 'dataops:anonymization-template:import']);

/** The code of a request naming a template neither shipped nor saved, as the masking run says it. */
const TEMPLATE_NOT_FOUND = 'TEMPLATE_NOT_FOUND';

/** The code of an import refused for what the file holds. */
const TEMPLATE_FILE_INVALID = 'TEMPLATE_FILE_INVALID';

/**
 * The masking templates of DataOps beyond their list, save and delete: what
 * a template leaves in clear in an org, read before a run, and a template
 * file imported as one of the user's. The export is the page's own: it writes
 * the file of a template it lists (`maskingTemplateFileText`) through the
 * Save dialog.
 *
 * Neither writes to an org. The read of what a template leaves names fields
 * and counts records; no value it samples leaves the extension, in its answer
 * or in the log.
 */
export class DataOpsTemplateHandler implements DomainHandler {
  /** @param deps - Injected handler dependencies. */
  constructor(private readonly deps: HandlerDeps) {}

  /** The masking templates the user saved, kept in the config store. */
  private get savedTemplates(): AnonymizationTemplateStore {
    return new AnonymizationTemplateStore(this.deps.configStore);
  }

  /** A template that ships, or else one the user saved, or one held for a dry run. */
  private findTemplate(templateId: string): ListedAnonymizationTemplate | undefined {
    return (
      ANONYMIZATION_TEMPLATES.find((t) => t.id === templateId) ??
      this.savedTemplates.load(templateId) ??
      this.heldTemplates.get(templateId)
    );
  }

  /**
   * Templates held for this handler's requests and never stored: the rules
   * file a dry run of `sandforge dataops --rules` reads, which a run saves in
   * the store and a dry run does not.
   */
  private readonly heldTemplates = new Map<string, ListedAnonymizationTemplate>();

  /** Hold a template for this handler's requests, without storing it: see {@link heldTemplates}. */
  holdTemplate(template: ListedAnonymizationTemplate): void {
    this.heldTemplates.set(template.id, template);
  }

  /**
   * Handle an incoming bridge message.
   *
   * @param msg - The typed base message from the webview.
   * @returns `true` if the message was handled, `false` otherwise.
   */
  async handle(msg: InboundRequest): Promise<boolean> {
    if (!TEMPLATE_TYPES.has(msg.type)) return false;
    this.deps.log(`[RX] ${msg.type} id=${msg.id}`);
    if (msg.type === 'dataops:anonymize:gaps') await this.handleGaps(msg);
    else this.handleImport(msg);
    return true;
  }

  /**
   * Answer `dataops:anonymize:gaps`: of the objects the template masks in the
   * org, the personal fields none of its rules masks, and a rule for each one
   * a run can write. Reads only: the inventory's describe and sample.
   */
  private async handleGaps(msg: InboundRequest): Promise<void> {
    const parsed = validatePayload(
      dataOpsAnonymizeGapsPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const template = this.findTemplate(parsed.templateId);
    if (!template) {
      sendHandlerError(
        this.deps,
        'dataops:anonymize:gaps',
        'dataops:error',
        msg,
        new Error(`Template "${parsed.templateId}" not found.`),
        { code: TEMPLATE_NOT_FOUND },
      );
      return;
    }
    try {
      const conn = await getJsforceConnection(
        parsed.orgId,
        this.deps.orgRegistry,
        this.deps.orgManager,
      );
      const gaps = await readTemplateGaps(
        orgSession(conn, 'dataops:anonymize:gaps'),
        this.deps.infraServices?.piiDetector ?? new PIIDetector(),
        {
          orgId: parsed.orgId,
          template,
          ...(parsed.objects ? { objects: parsed.objects } : {}),
        },
        undefined,
        // How the org classifies the fields in Setup, as Personal data reads it.
        toolingReadOf(conn),
      );
      const response = buildResponse(this.deps, msg, 'dataops:anonymize:gaps:response', {
        ...gaps,
      });
      this.deps.broker.postToWebview(response);
      const uncovered = gaps.objects.reduce(
        (sum, o) => sum + (o.status === 'scanned' ? o.uncovered.length : 0),
        0,
      );
      this.deps.log(
        `[TX] ${response.type} id=${response.id} objects=${gaps.objects.length} ` +
          `uncovered=${uncovered} requests=${gaps.requests}`,
      );
    } catch (err: unknown) {
      sendHandlerError(this.deps, 'dataops:anonymize:gaps', 'dataops:error', msg, err);
    }
  }

  /**
   * Import a template file as a template of the user's. The file is read as
   * the save reads its rules, each rule it holds wrong named; a name another
   * template goes by is numbered, `GDPR Standard (2)`, and the answer says
   * the name the file gave: refused, the export of a template that ships
   * could never be imported back, its name always taken.
   */
  private handleImport(msg: InboundRequest): void {
    const parsed = validatePayload(
      anonymizationTemplateImportPayloadSchema,
      msg,
      'dataops:error',
      this.deps,
    );
    if (!parsed) return;
    const read = readTemplateFile(parsed.content, parsed.fileName);
    if (!read.ok) {
      sendHandlerError(
        this.deps,
        'dataops:anonymization-template:import',
        'dataops:error',
        msg,
        new Error(problemsText(parsed.fileName, read.problems)),
        {
          code: TEMPLATE_FILE_INVALID,
          extraPayload: { fileName: parsed.fileName, problems: read.problems },
        },
      );
      return;
    }
    const ruled = objectsOfRules(read.template.rules);
    if (refusesNeverMasked(this.deps, 'dataops:anonymization-template:import', msg, ruled)) return;
    try {
      const taken = [...ANONYMIZATION_TEMPLATES, ...this.savedTemplates.list()].map((t) => t.name);
      const wanted = read.template.name.trim();
      const name = freeTemplateName(wanted, taken);
      const template = this.savedTemplates.create(name, read.template.rules);
      const response = buildResponse(
        this.deps,
        msg,
        'dataops:anonymization-template:import:response',
        { template, ...(name !== wanted ? { renamedFrom: wanted } : {}) },
      );
      this.deps.broker.postToWebview(response);
      this.deps.log(
        `[TX] ${response.type} id=${response.id} rules=${template.rules.length}` +
          `${name !== wanted ? ' renamed' : ''}`,
      );
    } catch (err: unknown) {
      sendHandlerError(
        this.deps,
        'dataops:anonymization-template:import',
        'dataops:error',
        msg,
        err,
      );
    }
  }
}
