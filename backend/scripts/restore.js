#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const logger = require('../src/logger');
const { decryptBackupFile, encryptBackupFile } = require('./backup');

function temporaryPath(directory, suffix) {
  return path.join(
    directory,
    `gogreen-restore-${process.pid}-${crypto.randomBytes(8).toString('hex')}${suffix}`,
  );
}

function removeIfPresent(filePath) {
  if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
}

function assertSQLiteFile(filePath) {
  const handle = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const read = fs.readSync(handle, header, 0, header.length, 0);
    if (read !== header.length || !header.equals(Buffer.from('SQLite format 3\0', 'ascii'))) {
      throw new Error('Backup does not contain a valid SQLite database');
    }
  } finally {
    fs.closeSync(handle);
  }
}

function databasePath() {
  if (process.env.DATABASE_URL?.startsWith('postgres')) {
    throw new Error('restore.js supports SQLite files only; use PostgreSQL restore tooling for DATABASE_URL');
  }
  return path.resolve(process.env.DB_PATH || path.join(__dirname, '../market.db'));
}

async function restoreFromBackup(backupFilePath) {
  let decryptedPath = null;
  let stagedDatabasePath = null;
  let currentDatabaseCopy = null;
  let currentEncryptedTempPath = null;
  try {
    if (!backupFilePath) {
      throw new Error('Backup file path is required');
    }
    
    // Resolve backup file path
    const resolvedBackupPath = path.resolve(backupFilePath);
    
    if (!fs.existsSync(resolvedBackupPath)) {
      throw new Error(`Backup file not found: ${resolvedBackupPath}`);
    }
    
    // Validate backup file format
    const fileName = path.basename(resolvedBackupPath);
    const encrypted = fileName.startsWith('market-') && fileName.endsWith('.db.enc');
    const plaintext = fileName.startsWith('market-') && fileName.endsWith('.db');
    if (!encrypted && !plaintext) {
      throw new Error('Invalid backup file format. Expected market-YYYY-MM-DD.db or .db.enc');
    }

    let restoreSourcePath = resolvedBackupPath;
    if (encrypted) {
      decryptedPath = temporaryPath(os.tmpdir(), '.db');
      decryptBackupFile(resolvedBackupPath, decryptedPath);
      restoreSourcePath = decryptedPath;
    }
    assertSQLiteFile(restoreSourcePath);
    
    // Determine database file path
    const dbPath = databasePath();
    const dbBackupPath = `${dbPath}.backup.enc`;
    
    // Keep a recoverable, encrypted copy of the current database before restore.
    if (fs.existsSync(dbPath)) {
      currentDatabaseCopy = temporaryPath(path.dirname(dbPath), '.db');
      currentEncryptedTempPath = temporaryPath(path.dirname(dbPath), '.enc.tmp');
      fs.copyFileSync(dbPath, currentDatabaseCopy);
      encryptBackupFile(currentDatabaseCopy, currentEncryptedTempPath);
      fs.renameSync(currentEncryptedTempPath, dbBackupPath);
      removeIfPresent(currentEncryptedTempPath);
      removeIfPresent(currentDatabaseCopy);
      currentDatabaseCopy = null;
      currentEncryptedTempPath = null;
      logger.info('Created encrypted backup of current database before restore');
    }
    
    // Stage the restored database beside its destination, then replace atomically.
    stagedDatabasePath = temporaryPath(path.dirname(dbPath), '.restore.tmp');
    fs.copyFileSync(restoreSourcePath, stagedDatabasePath);
    fs.renameSync(stagedDatabasePath, dbPath);
    stagedDatabasePath = null;
    
    logger.info(`Database restored from: ${fileName}`);
    console.log(`Database restored successfully from: ${fileName}`);
    if (fs.existsSync(dbBackupPath)) console.log(`Previous database backed up to: ${dbBackupPath}`);
    return dbPath;
    
  } catch (error) {
    logger.error('Restore failed:', { error: error.message });
    console.error('Restore failed:', error.message);
    throw error;
  } finally {
    for (const filePath of [decryptedPath, stagedDatabasePath, currentDatabaseCopy, currentEncryptedTempPath]) {
      try {
        removeIfPresent(filePath);
      } catch (cleanupError) {
        logger.warn('Failed to remove temporary restore file', { filePath, error: cleanupError.message });
      }
    }
  }
}

// Parse command line arguments
if (require.main === module) {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    console.error('Usage: node restore.js <backup-file-path>');
    console.error('Example: node restore.js backups/market-2024-01-01.db');
    process.exit(1);
  }
  
  const backupFilePath = args[0];
  restoreFromBackup(backupFilePath).catch(() => {
    process.exitCode = 1;
  });
}

module.exports = { restoreFromBackup };
