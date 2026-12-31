import { describe, it, expect } from 'vitest';
import i18n from '../../i18n';
import { moduleName, namesModule } from './moduleName';

describe('moduleName', () => {
  it('names a module as the navigation does', () => {
    expect(moduleName(i18n.t, 'frozen')).toBe('Frozen Dataset');
    expect(moduleName(i18n.t, 'dataops')).toBe('DataOps');
    expect(moduleName(i18n.t, 'checkpoint')).toBe('Checkpoints');
  });

  it('names a run recorded under an id of its own by the page it is done on', () => {
    expect(moduleName(i18n.t, 'clone')).toBe('Seed');
    expect(moduleName(i18n.t, 'csv')).toBe('Seed');
    expect(moduleName(i18n.t, 'frozendataset')).toBe('Frozen Dataset');
    expect(moduleName(i18n.t, 'empty')).toBe('DataOps');
    expect(moduleName(i18n.t, 'realtime')).toBe('Sync');
    expect(moduleName(i18n.t, 'users')).toBe('Back into service');
  });

  it('shows an id the navigation has no name for as it is', () => {
    expect(moduleName(i18n.t, 'cli')).toBe('cli');
  });
});

describe('namesModule', () => {
  it('reads a module named in an action label, whatever its case', () => {
    expect(namesModule('Forge clone', 'Forge')).toBe(true);
    expect(namesModule('Exécution de Seed', 'Seed')).toBe(true);
    expect(namesModule('Chargement du jeu de données figé', 'Jeu de données figé')).toBe(true);
  });

  it('does not read one the label leaves out', () => {
    expect(namesModule('Cleanup delete', 'Frozen Dataset')).toBe(false);
    expect(namesModule('Backup Restore', 'DataOps')).toBe(false);
  });
});
