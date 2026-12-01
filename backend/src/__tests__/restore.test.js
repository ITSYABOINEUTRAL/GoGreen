jest.mock('../../src/logger', () => ({ info: jest.fn(), error: jest.fn() }));
jest.mock('fs');

const fs = require('fs');
const path = require('path');
const { restoreFromBackup } = require('../../scripts/restore');

describe('restoreFromBackup', () => {
  let exit;
  let savedDatabaseUrl;

  beforeEach(() => {
    jest.clearAllMocks();
    savedDatabaseUrl = process.env.DATABASE_URL;
    // These tests exercise the SQLite file restore path regardless of the
    // database service selected by the surrounding CI matrix.
    process.env.DATABASE_URL = '';
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
  });

  afterEach(() => {
    exit.mockRestore();
    if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDatabaseUrl;
  });

  it('rejects missing and invalid backup files', async () => {
    fs.existsSync.mockReturnValue(false);
    await restoreFromBackup('/tmp/missing.db');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('rejects backup files with an invalid name', async () => {
    fs.existsSync.mockReturnValue(true);
    await restoreFromBackup('/tmp/database.db');
    expect(exit).toHaveBeenCalledWith(1);
    expect(fs.copyFileSync).not.toHaveBeenCalled();
  });

  it('creates a safety copy before restoring', async () => {
    fs.existsSync.mockReturnValue(true);
    const backupPath = path.resolve('/tmp/market-2026-01-01.db');
    await restoreFromBackup(backupPath);
    expect(fs.copyFileSync).toHaveBeenNthCalledWith(1, expect.stringContaining('market.db'), expect.stringContaining('market.db.backup'));
    expect(fs.copyFileSync).toHaveBeenNthCalledWith(2, backupPath, expect.stringContaining('market.db'));
  });

  it('rejects file restore when the active database is PostgreSQL', async () => {
    process.env.DATABASE_URL = 'postgres://ci.example/test';
    fs.existsSync.mockReturnValue(true);

    await restoreFromBackup(path.resolve('/tmp/market-2026-01-01.db'));

    expect(exit).toHaveBeenCalledWith(1);
    expect(fs.copyFileSync).not.toHaveBeenCalled();
  });
});
