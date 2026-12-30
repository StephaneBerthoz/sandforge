import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { frozenErrorWords } from './frozenErrorWords';

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);
const aliasOf = (orgId: string): string => (orgId === 'org-uat' ? 'UAT' : orgId);

describe('frozenErrorWords', () => {
  it('says a run with no configuration saved is to be saved first, without the message type the host names', () => {
    const words = frozenErrorWords(
      {
        code: 'CONFIG_MISSING',
        message:
          'No frozen dataset configuration saved — save the project configuration first ' +
          '(frozen:config:save: coverage axes, root object, budget, load rules).',
      },
      t,
      aliasOf,
    );

    expect(words).toBe(
      'No project configuration is saved, and the runs read the saved one. ' +
        'Click Save configuration on the Extract tab first.',
    );
    expect(words).not.toContain('frozen:config:save');
  });

  it('names the rules file an extraction looked for, and the button that writes one', () => {
    expect(
      frozenErrorWords(
        { code: 'RULES_MISSING', rulesPath: '/home/qa/.sandforge-sas/rules.json' },
        t,
        aliasOf,
      ),
    ).toBe(
      'No pseudonymization rules file at /home/qa/.sandforge-sas/rules.json: the extraction ' +
        'needs one. Click Create rules file on the Extract tab: an empty file clears every ' +
        'field without a rule.',
    );
  });

  it('says a load refused for its checkpoint first wrote nothing, and how to run it without', () => {
    expect(
      frozenErrorWords(
        { code: 'CHECKPOINT_REFUSED', message: 'The checkpoint before the load was refused.' },
        t,
        aliasOf,
      ),
    ).toBe(
      'The load was refused before it wrote anything: the checkpoint it was to take first of ' +
        'the objects it writes was refused, or could not be taken, which the SandForge output ' +
        'says. Nothing was written. Untick Checkpoint first to load without it, or fix what ' +
        'refuses it.',
    );
  });

  it('says a load its own journal stopped by the call, the disk and the way out, none in the host’s English', () => {
    const payload = {
      code: 'RUN_FILE_UNWRITTEN',
      message:
        "The load's journal could not take the line of a call of 200 Case row(s) (ENOSPC: no " +
        'space left on device, write): the call was not sent, nor any after it, and the load ' +
        'stopped there.\nThe load failed after it had created 2 record(s) (Account: 2).',
    };

    const words = frozenErrorWords(payload, t, aliasOf);
    expect(words).toContain('The call of Case was not sent, nor any after it');
    expect(words).toContain('The disk is full (ENOSPC).');
    expect(words).toContain('restore the right to write in the sas');
    expect(words).not.toContain('The load failed after');
    // A replay keeps no sas of the person's: the way out names the storage folder.
    expect(frozenErrorWords(payload, t, aliasOf, 'replay')).toContain(
      "restore the right to write in SandForge's storage folder",
    );
    expect(frozenErrorWords({ code: 'RUN_FILE_UNWRITTEN' }, t, aliasOf)).toBeUndefined();
  });

  it('names the source a load was refused into by the name the panel gives it', () => {
    expect(
      frozenErrorWords(
        {
          code: 'GUARD_REFUSED',
          guard: 'source-is-target',
          orgId: 'org-uat',
          message: 'this org is the dataset SOURCE (manifest source.orgId)',
        },
        t,
        aliasOf,
      ),
    ).toBe(
      'UAT is the org this dataset was extracted from: a load never goes back into its ' +
        'source, and nothing was written. Pick another sandbox as the target.',
    );
  });

  it('says each entry guard that refused a load, its org by the name the panel gives it', () => {
    const refused = (guard: string): string | undefined =>
      frozenErrorWords({ code: 'GUARD_REFUSED', guard, orgId: 'org-uat' }, t, aliasOf);

    expect(refused('non-sandbox')).toBe(
      'UAT is no sandbox, scratch org or Developer Edition org: a load goes into those alone, ' +
        'and nothing was written. Pick one of those as the target.',
    );
    expect(refused('protected-environment')).toBe(
      'UAT is among the protected orgs of the configuration, and nothing was written. Pick ' +
        'another sandbox, or review that list if this org was retired.',
    );
    expect(refused('unmocked-callouts')).toBe(
      'The records of a load into UAT would trigger real external calls: its callouts are not ' +
        'mocked, and nothing was written. Deploy the mock configuration to that org, then load ' +
        'again.',
    );
    expect(frozenErrorWords({ code: 'GUARD_REFUSED', guard: 'empty-dataset' }, t, aliasOf)).toBe(
      'The dataset holds no record, and nothing was written. Run the selection and the ' +
        'extraction again with a coverage matrix that matches the source.',
    );
  });

  it('says a sandbox marked Staging is refused for the mark, and how to go on', () => {
    // Said "UAT is no sandbox", it sent the user looking for an org type the
    // sandbox had all along.
    expect(
      frozenErrorWords(
        { code: 'GUARD_REFUSED', guard: 'non-sandbox', orgId: 'org-uat', tier: 'staging' },
        t,
        aliasOf,
      ),
    ).toBe(
      'UAT is a sandbox marked Staging: it holds real data, and a load never goes into one. ' +
        'Nothing was written. Pick another sandbox, or, if this one holds no real data, untick ' +
        'Staging in its Edit dialog on the Organizations page.',
    );
  });

  it('says an extraction out of its time would be again, and to keep fewer roots', () => {
    // "Try it again" sent the same extraction of the same roots to the same end.
    expect(frozenErrorWords({ code: 'EXTRACT_TIMEOUT', minutes: 15 }, t, aliasOf)).toBe(
      'The extraction ran out of its 15 minutes and stopped, and nothing was written: it reads ' +
        'every record of the roots the selection kept, so run again it would stop again. Keep ' +
        'fewer roots: lower the budget in the configuration, or narrow the axes, then run the ' +
        'selection and the extraction again.',
    );
  });

  it('says a load refused for the data storage the target has left, with the pilot and a smaller dataset', () => {
    expect(
      frozenErrorWords(
        {
          code: 'FROZEN_STORAGE_EXCEEDED',
          orgId: 'org-uat',
          storage: { estimateMB: 7.301, remainingMB: 5, maxMB: 5 },
        },
        t,
        aliasOf,
      ),
    ).toBe(
      "The dataset's records take about 7.31 MB of data storage, and UAT has 5 MB left of 5 MB: " +
        'the load would stop part way through, and nothing was written. Load a pilot first, one ' +
        'root folder of it; or extract a smaller dataset: lower the budget in the configuration, ' +
        'then run the selection and the extraction again; or free data storage in UAT.',
    );
    expect(
      frozenErrorWords(
        {
          code: 'FROZEN_STORAGE_EXCEEDED',
          orgId: 'org-uat',
          storage: { estimateMB: 7.3, remainingMB: 5, maxMB: 5, freedMB: 1 },
        },
        t,
        aliasOf,
      ),
    ).toContain('with about 1 MB freed first by the records the reload deletes');
    expect(
      frozenErrorWords({ code: 'FROZEN_STORAGE_EXCEEDED', orgId: 'org-uat' }, t, aliasOf),
    ).toBeUndefined();
  });

  it('says what its gate took off what the target says it has left: what runs from this machine wrote that it has not counted yet', () => {
    // "0.5 MB, and UAT has 5 MB left of 5 MB" read as a refusal made in
    // error: the gate had taken off what another run was still writing.
    const storage = {
      estimateMB: 0.5,
      remainingMB: 5,
      maxMB: 5,
      uncountedWrites: { mb: 4.8, runs: 1, minutes: 2, writing: 1 },
    };
    const said = 'Of what the org says it has left, about 4.8 MB is taken by what runs from this';

    expect(
      frozenErrorWords({ code: 'FROZEN_STORAGE_EXCEEDED', orgId: 'org-uat', storage }, t, aliasOf),
    ).toContain(`and nothing was written. ${said}`);
    expect(
      frozenErrorWords(
        { code: 'FROZEN_STORAGE_EXCEEDED', orgId: 'org-uat', storage: { ...storage, pilot: true } },
        t,
        aliasOf,
      ),
    ).toContain(said);
    expect(
      frozenErrorWords(
        { code: 'FROZEN_STORAGE_EXCEEDED', orgId: 'org-uat', storage },
        t,
        aliasOf,
        'replay',
      ),
    ).toContain(said);
  });

  it('says the half MB its gate kept for the rounding of what the target says it has left, when that alone refused the load', () => {
    const storage = { estimateMB: 0.6, remainingMB: 1, maxMB: 5, roundingMB: 0.5 };
    const said =
      'Salesforce says what is left rounded to the MB: up to 0.5 MB of it may be taken already.';
    for (const run of [undefined, 'replay'] as const) {
      expect(
        frozenErrorWords(
          { code: 'FROZEN_STORAGE_EXCEEDED', orgId: 'org-uat', storage },
          t,
          aliasOf,
          run,
        ),
      ).toContain(said);
    }
  });

  it('says a pilot refused for the data storage of its root folder, naming no pilot as the way out', () => {
    // Held to its root folder, a pilot refused so was told to load a pilot first.
    expect(
      frozenErrorWords(
        {
          code: 'FROZEN_STORAGE_EXCEEDED',
          orgId: 'org-uat',
          storage: { estimateMB: 1.204, remainingMB: 1, maxMB: 5, pilot: true },
        },
        t,
        aliasOf,
      ),
    ).toBe(
      "The pilot's root folder takes about 1.21 MB of data storage, and UAT has 1 MB left of " +
        '5 MB: the pilot would stop part way through, and nothing was written. Extract a ' +
        'smaller dataset: lower the budget in the configuration, then run the selection and ' +
        'the extraction again; or free data storage in UAT.',
    );
  });

  it('says every refusal of its own by its code, what to do among it', () => {
    const said = (code: string): string | undefined => frozenErrorWords({ code }, t, aliasOf);

    expect(said('SELECTION_MISSING')).toBe(
      'No selection is saved, and this step starts from one: the extraction takes its records ' +
        'from it, the draft of the rules its objects. Click Run ' +
        'selection on the Extract tab first.',
    );
    expect(said('SELECTION_EMPTY')).toContain('click Run selection again');
    expect(said('CONTROL_FAILED')).toContain('and nothing was written');
    expect(said('SALT_MISSING')).toContain('SANDFORGE_FROZEN_SALT');
    expect(said('SAS_PATH_REFUSED')).toContain('outside any repository');
    expect(said('NO_LOAD')).toContain('No load into this org');
    expect(said('NOT_RECORDED')).toContain('cannot be told from the ones it linked');
    // Refused by remove and by a reload alike, it names what is left to do.
    expect(said('NOT_RECORDED')).toContain('refresh the sandbox to start again from its copy');
    expect(said('LOAD_CHANGED')).toContain('nothing was deleted');
    expect(said('TARGET_REFRESHED')).toContain('the refresh deleted the records it created');
    expect(said('LOAD_STOPPED')).toContain('no counting contract');
    expect(said('TIMEOUT')).toBe('This step ran out of time and stopped. Try it again.');
  });

  it('names the folder refused and the repository that holds it, and where to set another', () => {
    expect(
      frozenErrorWords(
        { code: 'SAS_PATH_REFUSED', path: '/work/app/sas', repo: '/work/app' },
        t,
        aliasOf,
      ),
    ).toBe(
      '/work/app/sas is inside the repository /work/app: committed, what Frozen keeps there ' +
        'could be tied back to the real records. Nothing was written. In Advanced configuration ' +
        '(JSON) on the Extract tab, set sasDir, or datasetDir if it is the folder named here, to ' +
        'a folder outside any repository, then click Save configuration.',
    );
  });

  it('says the loads a refused sas keeps are to be removed before sasDir changes, which a load from elsewhere would not replace', () => {
    const refused = { code: 'SAS_PATH_REFUSED', path: '/work/app/sas', repo: '/work/app' };

    expect(frozenErrorWords({ ...refused, loadsLeft: 2 }, t, aliasOf)).toBe(
      '/work/app/sas is inside the repository /work/app: committed, what Frozen keeps there ' +
        'could be tied back to the real records. Nothing was written. This folder still keeps ' +
        "2 loads whose records are in an org. Delete them first with Delete the last load's records on " +
        'the Load tab: a load from another folder would not replace them, and would write the ' +
        'dataset again beside them. In Advanced configuration (JSON) on the Extract tab, set ' +
        'sasDir, or datasetDir if it is the folder named here, to a folder outside any ' +
        'repository, then click Save configuration.',
    );
    expect(frozenErrorWords({ ...refused, loadsLeft: 1 }, t, aliasOf)).toContain(
      'This folder still keeps a load whose records are in an org. Delete them first with Delete ' +
        "the last load's records on the Load tab: a load from another folder would not replace it",
    );
    // A failed read is no folder found empty.
    expect(frozenErrorWords({ ...refused, loadsUnread: true }, t, aliasOf)).toContain(
      'What this folder keeps could not be read. If it keeps a load, delete its records first with ' +
        "Delete the last load's records on the Load tab: a load from another folder would not replace it.",
    );
    expect(frozenErrorWords(refused, t, aliasOf)).not.toContain('still keeps');
  });

  it('names the org or the object a selection was made of, and the button that makes another', () => {
    const code = 'SELECTION_OF_ANOTHER_SOURCE';
    expect(frozenErrorWords({ code, selectionOrgId: 'org-uat' }, t, aliasOf)).toBe(
      "The selection was made in UAT, and its root records are that org's: nothing was " +
        'written. Click Run selection again, or pick UAT as Source org.',
    );
    expect(
      frozenErrorWords({ code, selectionObject: 'Case', rootObject: 'Account' }, t, aliasOf),
    ).toBe(
      'The selection was made for Case, and Root object is now Account: nothing was written. ' +
        'Click Run selection again.',
    );
    // Named by neither, the host's message is shown.
    expect(frozenErrorWords({ code }, t, aliasOf)).toBeUndefined();
  });

  it('says a selection whose root records are all gone left the dataset frozen before', () => {
    const words = frozenErrorWords({ code: 'SELECTION_ROOTS_GONE', roots: 3 }, t, aliasOf);
    expect(words).toContain('None of the root records the selection kept (3) could be read');
    expect(words).toContain('a dataset frozen before is kept. Click Run selection again.');
  });

  it('names the objects a dataset lost, and says how to have it whole', () => {
    expect(
      frozenErrorWords({ code: 'DATASET_INCOMPLETE', objects: 'Contact 0/1' }, t, aliasOf),
    ).toBe(
      'The frozen dataset is not whole: its files hold fewer records than the extraction counted ' +
        '(Contact 0/1). Nothing was written. Click Run extraction again, or put back the files ' +
        'it lost.',
    );
    expect(frozenErrorWords({ code: 'DATASET_INCOMPLETE' }, t, aliasOf)).toBeUndefined();
  });

  it('says a selection past its budget with the figures the host measured, the heaviest named', () => {
    expect(
      frozenErrorWords(
        {
          code: 'BUDGET_EXCEEDED',
          total: 3200,
          budgetMax: 2500,
          heaviest: ['FeedItem 900', 'Event 400'],
        },
        t,
        aliasOf,
      ),
    ).toBe(
      'The selection measured 3,200 records for a budget of 2,500. The heaviest: FeedItem 900, ' +
        'Event 400. Leave out the objects the dataset does not need, narrow the coverage axes ' +
        'or edge cases, or raise the budget.',
    );
  });

  it('says what a removal left of the load a verification was asked of', () => {
    expect(frozenErrorWords({ code: 'LOAD_REMOVED', left: 3 }, t, aliasOf)).toContain(
      'left 3 of them in the org',
    );
    expect(frozenErrorWords({ code: 'LOAD_REMOVED', left: 0 }, t, aliasOf)).toContain(
      'there is nothing to verify',
    );
  });

  it('says what a load asks the configuration for, each as the host names it', () => {
    expect(
      frozenErrorWords(
        {
          code: 'LOAD_CONFIG',
          gaps: ['requiredFieldDefaults["OpportunityLineItem.UnitPrice"]: a value'],
        },
        t,
        aliasOf,
      ),
    ).toBe(
      'The dataset leaves required fields empty that the configuration does not cover, and ' +
        'nothing was written. Declare them all in the configuration, then load again: ' +
        'requiredFieldDefaults["OpportunityLineItem.UnitPrice"]: a value',
    );
  });

  it('says a field no reload can look a record up by, and what to key the object on', () => {
    expect(
      frozenErrorWords(
        {
          code: 'LOAD_CONFIG',
          uncomparableKey: { objectApiName: 'Contact', field: 'LastSeen__c', type: 'datetime' },
        },
        t,
        aliasOf,
      ),
    ).toBe(
      'Contact.LastSeen__c cannot be an identity key: the target gives it the type datetime, by ' +
        'which no record can be looked up, and nothing was written. Key Contact on an external ' +
        'id or on text fields in identityKeys of the configuration, then load again.',
    );
  });

  it("leaves what the org or the disk said in the host's words, and a refusal that names too little", () => {
    for (const payload of [
      { code: 'GUARD_REFUSED', guard: 'non-sandbox' },
      { code: 'GUARD_REFUSED', guard: 'source-is-target' },
      { code: 'GUARD_REFUSED', guard: 'guard-refused', orgId: 'org-uat' },
      { code: 'RULES_MISSING' },
      { code: 'BUDGET_EXCEEDED' },
      { code: 'LOAD_CONFIG', message: 'Pilot mode requires config.rootObjectApiName' },
      { code: 'LOAD_ERROR', message: 'No frozen dataset found' },
      { code: 'EXTRACT_ERROR', message: 'INVALID_SESSION_ID' },
      // A stop the host did not count, a sas it did not name, a refusal of
      // record types that names none of them.
      { code: 'LOAD_CANCELLED', message: 'The load was cancelled before it had written…' },
      { code: 'SAS_CHANGED', message: 'The sas changed since the last load…' },
      { code: 'LOAD_CONFIG', recordTypesUntold: { reason: 'label', objectApiName: 'Account' } },
      { code: 'LOAD_CONFIG', uncomparableKey: { objectApiName: 'Contact' } },
      undefined,
    ]) {
      expect(frozenErrorWords(payload, t, aliasOf)).toBeUndefined();
    }
  });

  describe('what showed the host’s English in every locale', () => {
    it('says a load stopped before its first write wrote nothing', () => {
      expect(
        frozenErrorWords(
          {
            code: 'LOAD_CANCELLED',
            written: 0,
            message:
              'The load was cancelled before it created or deleted a record: the mapping is left as it was.',
          },
          t,
          aliasOf,
        ),
      ).toBe(
        'You stopped the load before it wrote anything, and nothing was written. Run the load ' +
          'again when you are ready.',
      );
    });

    it('says what a load stopped part way had written, and what takes it back', () => {
      expect(frozenErrorWords({ code: 'LOAD_CANCELLED', written: 204 }, t, aliasOf)).toBe(
        'You stopped the load part way. Records it had written by then, created or deleted: 204. ' +
          'What it created is kept in the sas mapping: a removal deletes it, and a reload ' +
          'deletes it or finds it again.',
      );
    });

    it('says of a load stopped with a call unanswered what the org may hold, not that it wrote nothing', () => {
      const payload = {
        code: 'LOAD_CANCELLED',
        written: 0,
        mayHaveBeenWritten: [
          { objectApiName: 'Account', rows: 2 },
          { objectApiName: 'Contact', rows: 200 },
        ],
      };
      expect(frozenErrorWords(payload, t, aliasOf)).toBe(
        'You stopped the load. No record is known to have been created or deleted, but the org may ' +
          'hold those of a call no answer came back for: Account: 2, Contact: 200. The next load ' +
          'of this dataset into this org is refused until that call is settled, and says how.',
      );
      expect(frozenErrorWords(payload, t, aliasOf, 'replay')).toBe(
        'You stopped the replay. No record is known to have been created, but the org may hold ' +
          'those of a call no answer came back for: Account: 2, Contact: 200. The next replay of ' +
          'this checkpoint into this org is refused until that call is settled, and says how.',
      );
    });

    it('names the sas a verification read and the one the load wrote to, each way it changed', () => {
      const sas = (sasMoved: boolean, contractThere: boolean): string | undefined =>
        frozenErrorWords(
          {
            code: 'SAS_CHANGED',
            sasDir: '/home/qa/sas-b',
            loadSas: '/home/qa/sas-a',
            sasMoved,
            contractThere,
          },
          t,
          aliasOf,
        );

      expect(sas(false, false)).toBe(
        'The sas changed since the last load: /home/qa/sas-b no longer holds the counting ' +
          'contract the load wrote there. Load the dataset again, then verify.',
      );
      expect(sas(true, true)).toBe(
        'The sas folder changed since the last load: its counting contract is in ' +
          '/home/qa/sas-a, and the mapping read is the one in /home/qa/sas-b. Set the sas folder ' +
          'back to the one the load wrote to in the configuration, or load the dataset again; ' +
          'then verify.',
      );
      expect(sas(true, false)).toBe(
        'The sas folder changed since the last load: the load wrote to /home/qa/sas-a, which no ' +
          'longer holds its counting contract, and the mapping read is the one in /home/qa/sas-b. ' +
          'Move the sas back to /home/qa/sas-a and set the sas folder to it in the ' +
          'configuration, or load the dataset again; then verify.',
      );
    });

    it('says a removal a card offered after another took the load found nothing to delete', () => {
      expect(frozenErrorWords({ code: 'ALREADY_REMOVED' }, t, aliasOf)).toBe(
        'The records this load created were deleted already, and nothing was deleted. The card ' +
          'now shows the load as the sas holds it.',
      );
      expect(frozenErrorWords({ code: 'NOTHING_TO_REMOVE' }, t, aliasOf)).toBe(
        'This load created no record a removal can delete, and nothing was deleted. The card now ' +
          'shows the load as the sas holds it.',
      );
    });

    it('says Production Guard’s answer to a load as every page says it', () => {
      expect(
        frozenErrorWords(
          {
            code: 'GUARD_REFUSED',
            guard: 'guard-refused',
            decision: 'declined',
            message: 'Production guard refused insert on Account: confirmation declined',
          },
          t,
          aliasOf,
        ),
      ).toBe("Cancelled at Production Guard's confirmation: nothing was changed in the org.");
      expect(
        frozenErrorWords(
          {
            code: 'GUARD_REFUSED',
            guard: 'guard-refused',
            decision: 'refused',
            reason: 'insert is not allowed on UAT',
          },
          t,
          aliasOf,
        ),
      ).toBe(
        'Production Guard refused this operation, and nothing was changed in the org. Its ' +
          'reason: insert is not allowed on UAT',
      );
    });

    it('names the record types a load could not tell apart, and what to do', () => {
      expect(
        frozenErrorWords(
          {
            code: 'LOAD_CONFIG',
            recordTypesUntold: {
              reason: 'label',
              objectApiName: 'Account',
              name: 'Retail',
              recordTypes: ['acme__Retail', 'Retail'],
            },
          },
          t,
          aliasOf,
        ),
      ).toBe(
        // A dataset extracted now keeps each record's record type by its name,
        // and loads where two share the label: the refusal is an old dataset's.
        "The dataset's Account records name their record type “Retail” by its label alone " +
          "(they were extracted before SandForge kept each record's record type by its name), " +
          'and acme__Retail, Retail share that label in the source org: which one each record ' +
          'had cannot be told, and nothing was written. Click Run extraction again: a dataset ' +
          "extracted now keeps each record's record type by its name.",
      );
      expect(
        frozenErrorWords(
          {
            code: 'LOAD_CONFIG',
            recordTypesUntold: {
              reason: 'namespace',
              objectApiName: 'Account',
              name: 'Retail',
              recordTypes: ['acme__Retail', 'Retail'],
            },
          },
          t,
          aliasOf,
        ),
      ).toContain('Click Run extraction again');
    });

    it('says a load refused for the emails the org delivers, and the box that lets it through', () => {
      // The host's sentence names --accept-emails, which no page has.
      expect(
        frozenErrorWords(
          {
            code: 'EMAILS_NOT_ACCEPTED',
            orgId: 'org-uat',
            message: '… Nothing was written. Add --accept-emails to load all the same, …',
          },
          t,
          aliasOf,
        ),
      ).toBe(
        'UAT delivers every email what still runs sends as the load writes, or would not say ' +
          'whether it does, and nothing was written. Tick “Load even though UAT delivers the ' +
          "emails” to load all the same, tick Mute automation to keep quiet what tests the org's " +
          "bypass, or set the org's deliverability to System email only.",
      );
    });

    it('says a load refused for what the org runs as it writes, naming it, and the box that lets it through', () => {
      // The host's sentence names --accept-automation, which no page has.
      const words = frozenErrorWords(
        {
          code: 'AUTOMATION_NOT_ACCEPTED',
          orgId: 'org-uat',
          message: '… Nothing was written. Add --accept-automation to load all the same, …',
          automation: {
            firing: [
              {
                objectApiName: 'OpportunityLineItem',
                kind: 'flow',
                name: 'GC Gate OLI Delete',
                writes: ['insert'],
              },
            ],
            accepted: false,
          },
        },
        t,
        aliasOf,
      );

      expect(words).toBe(
        'UAT runs automation as the load writes its records (OpportunityLineItem — Flow: GC Gate ' +
          'OLI Delete), and nothing was written. Tick “Load although UAT runs automation as the ' +
          'records go in” to load all the same, tick Mute automation to keep quiet what tests the ' +
          "org's bypass, or turn that automation off in UAT.",
      );
      expect(words).not.toContain('--');
      // What could not be read, nothing named.
      expect(
        frozenErrorWords(
          {
            code: 'AUTOMATION_NOT_ACCEPTED',
            orgId: 'org-uat',
            automation: { firing: [], unread: [{ part: 'automation', reason: 'x' }] },
          },
          t,
          aliasOf,
        ),
      ).toMatch(/^What UAT runs as the load writes could not be read, and nothing was written\. /);
      // A removal's refusal of the same code names no load's question: the host's words stay.
      expect(
        frozenErrorWords({ code: 'AUTOMATION_NOT_ACCEPTED', orgId: 'org-uat' }, t, aliasOf),
      ).toBeUndefined();
    });

    it('says a load refused past the emails the org has left today, with its figures', () => {
      expect(
        frozenErrorWords(
          {
            code: 'FROZEN_EMAILS_EXCEEDED',
            orgId: 'org-uat',
            emails: {
              counted: [
                { limit: 'DailyWorkflowEmails', emails: 72, verdict: 'fits', remaining: 8040 },
                { limit: 'SingleEmail', emails: 72, verdict: 'exceeds', remaining: 15, max: 15 },
              ],
            },
          },
          t,
          aliasOf,
        ),
      ).toBe(
        'The load would make UAT send more emails than it has left today (Single emails: about ' +
          '72, 15 of 15 left), and nothing was written. Tick Mute automation to keep quiet what ' +
          'sends them, or load into an org with more emails left today.',
      );
      expect(
        frozenErrorWords({ code: 'FROZEN_EMAILS_EXCEEDED', orgId: 'org-uat' }, t, aliasOf),
      ).toBeUndefined();
    });

    it('says a load refused past the API requests the org has left today, with its figures', () => {
      // The host's sentence tells to write fewer records, which a dataset
      // loaded whole cannot, in English in every locale.
      expect(
        frozenErrorWords(
          {
            code: 'API_BUDGET_EXCEEDED',
            orgId: 'org-uat',
            message: 'The run takes about 30 API requests … or write fewer records.',
            apiRequests: { verdict: 'exceeds', estimate: 30, remaining: 25, max: 15000 },
          },
          t,
          aliasOf,
        ),
      ).toBe(
        'The load would take about 30 API requests of UAT, which has 25 of its 15,000 daily ' +
          'requests left: it would stop part way through, and nothing was written. Load once ' +
          'the org has requests to spare — the daily limit is counted over the last 24 hours —, ' +
          'or into an org with more left today.',
      );
      expect(
        frozenErrorWords({ code: 'API_BUDGET_EXCEEDED', orgId: 'org-uat' }, t, aliasOf),
      ).toBeUndefined();
    });

    it('says each in the interface language', async () => {
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        const refusal = fr.frozen.refusal;
        expect(frozenErrorWords({ code: 'LOAD_CANCELLED', written: 0 }, t, aliasOf)).toBe(
          `${refusal.loadCancelled.explanation} ${refusal.loadCancelled.action}`,
        );
        expect(frozenErrorWords({ code: 'ALREADY_REMOVED' }, t, aliasOf)).toBe(
          `${refusal.alreadyRemoved.explanation} ${refusal.alreadyRemoved.action}`,
        );
        expect(
          frozenErrorWords(
            { code: 'GUARD_REFUSED', guard: 'guard-refused', decision: 'declined' },
            t,
            aliasOf,
          ),
        ).toBe(fr.common.refusal.guardDeclined);
        expect(
          frozenErrorWords(
            {
              code: 'SAS_CHANGED',
              sasDir: '/s',
              loadSas: '/s',
              sasMoved: false,
              contractThere: false,
            },
            t,
            aliasOf,
          ),
        ).toContain(refusal.sasChanged.emptiedAction);
      } finally {
        await i18n.changeLanguage('en');
      }
    });
  });

  it('has each refusal in every language, none of them left in English', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(frozenErrorWords({ code: 'TARGET_REFRESHED' }, t, aliasOf)).toBe(
        `${fr.frozen.refusal.targetRefreshed.explanation} ${fr.frozen.refusal.targetRefreshed.action}`,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says them in the interface language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      expect(frozenErrorWords({ code: 'CONFIG_MISSING' }, t, aliasOf)).toBe(
        `${fr.frozen.refusal.configMissing.explanation} ${fr.frozen.refusal.configMissing.action}`,
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  describe('of a replay of a checkpoint', () => {
    it('says a sandbox marked Staging takes a replay once its name is typed, never that it takes none', () => {
      // A replay goes into a sandbox marked Staging once its name is typed
      // under the simulation: "a replay never goes into one" was no longer so.
      const said = frozenErrorWords(
        { code: 'GUARD_REFUSED', guard: 'non-sandbox', orgId: 'org-uat', tier: 'staging' },
        t,
        aliasOf,
        'replay',
      );
      expect(said).toContain('UAT is a sandbox marked Staging');
      expect(said).toContain('once its name is typed under the simulation');
      expect(said).not.toContain('never goes');
    });

    it('says each refusal of the replay’s own guard by the box that lifts it', () => {
      expect(
        frozenErrorWords(
          { code: 'REPLAY_SAME_ORG', params: { checkpoint: 'Before UAT', target: 'QA' } },
          t,
          aliasOf,
          'replay',
        ),
      ).toBe(
        'QA is the org this checkpoint was taken of: a replay creates copies of its records in another org, and nothing was written. To bring QA back to that moment, use Rewind.',
      );
      expect(
        frozenErrorWords(
          { code: 'REPLAY_REAL_DATA', params: { why: 'storage', mb: 5120 } },
          t,
          aliasOf,
          'replay',
        ),
      ).toContain('(5,120 MB of data storage)');
      expect(
        frozenErrorWords(
          { code: 'REPLAY_REAL_DATA', params: { why: 'staging' } },
          t,
          aliasOf,
          'replay',
        ),
      ).toContain('Tick Mask personal data, then simulate again.');
      expect(frozenErrorWords({ code: 'REPLAY_COPY_UNKNOWN' }, t, aliasOf, 'replay')).toContain(
        'declare that it holds no real data, which the audit trail keeps',
      );
      expect(
        frozenErrorWords(
          { code: 'REPLAY_TOO_MANY', params: { records: 140000, max: 100000 } },
          t,
          aliasOf,
          'replay',
        ),
      ).toContain('Untick some objects, then simulate again.');
      expect(frozenErrorWords({ code: 'MAX_RECORDS' }, t, aliasOf, 'replay')).toContain(
        'Simulate again.',
      );
    });

    it('says what DataOps masked or erased since the checkpoint, and that a simulation asks for it', () => {
      const said = (params: Record<string, string | number>) =>
        frozenErrorWords({ code: 'REWIND_PREDATES_ERASURE', params }, t, aliasOf, 'replay');
      const way =
        'Nothing was written. Simulate again, then tick the box about it under the simulation to replay all the same.';
      const masked =
        'DataOps on this machine masked Contact.Email after this checkpoint was taken: the replay would set QA up with the values from before the masking.';
      const erased =
        "DataOps on this machine erased a person's records from Case, Contact after this checkpoint was taken: the replay would create them again in QA if it still holds them.";
      expect(said({ target: 'QA', fields: 'Contact.Email' })).toBe(`${masked} ${way}`);
      expect(said({ target: 'QA', objects: 'Case, Contact' })).toBe(`${erased} ${way}`);
      expect(said({ target: 'QA', fields: 'Contact.Email', objects: 'Case, Contact' })).toBe(
        `${masked} ${erased} ${way}`,
      );
      expect(said({ target: 'QA', objectsThere: 'Lead' })).toBe(
        "DataOps on this machine erased a person's records from Lead in QA: the replay would " +
          `create them again there if this checkpoint holds them. ${way}`,
      );
      const afterList = 'That came after the list you accepted, which says nothing of it.';
      expect(said({ target: 'QA', fields: 'Contact.Email', maskedAfterList: 1 })).toBe(
        `${masked} ${afterList} ${way}`,
      );
      expect(said({ target: 'QA', objects: 'Case, Contact', erasedAfterList: 1 })).toBe(
        `${erased} ${afterList} ${way}`,
      );
      // Naming neither, the host's words say it.
      expect(said({ target: 'QA' })).toBeUndefined();
    });

    it('says the load’s gates and a removal’s refusals of a replay, in no word of a dataset or a load', () => {
      const said = [
        frozenErrorWords(
          {
            code: 'FROZEN_STORAGE_EXCEEDED',
            orgId: 'org-uat',
            storage: { estimateMB: 4.21, remainingMB: 2, maxMB: 5 },
          },
          t,
          aliasOf,
          'replay',
        ),
        frozenErrorWords(
          {
            code: 'API_BUDGET_EXCEEDED',
            orgId: 'org-uat',
            apiRequests: { estimate: 900, remaining: 10, max: 15000 },
          },
          t,
          aliasOf,
          'replay',
        ),
        frozenErrorWords({ code: 'EMAILS_NOT_ACCEPTED', orgId: 'org-uat' }, t, aliasOf, 'replay'),
        frozenErrorWords(
          {
            code: 'AUTOMATION_NOT_ACCEPTED',
            orgId: 'org-uat',
            automation: { firing: [{ objectApiName: 'Account', kind: 'flow', name: 'Stamp' }] },
          },
          t,
          aliasOf,
          'replay',
        ),
        frozenErrorWords({ code: 'LOAD_CHANGED' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'JOB_UNDERWAY' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'TARGET_REFRESHED' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'LOAD_STOPPED' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'LOAD_REMOVED', left: 3 }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'ALREADY_REMOVED' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'NOTHING_TO_REMOVE' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'NO_LOAD' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'LOAD_CANCELLED', written: 12 }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'CHECKPOINT_REFUSED' }, t, aliasOf, 'replay'),
        frozenErrorWords({ code: 'LOAD_CONFIG', gaps: ['Case.Origin'] }, t, aliasOf, 'replay'),
        frozenErrorWords(
          { code: 'GUARD_REFUSED', guard: 'non-sandbox', tier: 'staging', orgId: 'org-uat' },
          t,
          aliasOf,
          'replay',
        ),
      ];
      expect(said.every((words) => typeof words === 'string' && words !== '')).toBe(true);
      expect(said[0]).toBe(
        'The checkpoint’s records take about 4.21 MB of data storage, and UAT has 2 MB left of 5 MB: the replay would stop part way through, and nothing was written. Untick some objects, or free data storage in UAT.',
      );
      expect(said[3]).toContain('(Account — Flow: Stamp)');
      expect(said.filter((words) => /dataset|\bload\b|\bloads\b/i.test(words ?? ''))).toEqual([]);
    });

    it('keeps the host’s words for a refusal it has no words of a replay for', () => {
      expect(frozenErrorWords({ code: 'CONFIG_MISSING' }, t, aliasOf, 'replay')).toBeUndefined();
      expect(
        frozenErrorWords(
          { code: 'GUARD_REFUSED', guard: 'source-is-target', orgId: 'org-uat' },
          t,
          aliasOf,
          'replay',
        ),
      ).toBeUndefined();
      expect(frozenErrorWords({ code: 'REPLAY_SAME_ORG' }, t, aliasOf, 'replay')).toBeUndefined();
    });
  });
});
