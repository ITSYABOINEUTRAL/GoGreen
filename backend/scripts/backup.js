#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('../src/logger');

const ENCRYPTED_EXT = '.enc';
const ENCRYPTION_ALGORITHM = 'aes-256-gcm';
const ENCRYPTION_IV_LENGTH = 12;
const ENCRYPTION_TAG_LENGTH = 16;

function backupEncryptionKey() {
  const secret = process.env.BACKUP_ENCRYPTION_KEY || process.env.ENCRYPTION_SECRET;
  if (!secret) {
    throw new Error(
      'BACKUP_ENCRYPTION_KEY (or ENCRYPTION_SECRET) env variable is required to encrypt backups'
    );
  }
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * Encrypt a plaintext backup file into `<file>.enc`.
 * Format: iv(12) | authTag(16) | ciphertext.
 */
function encryptBackupFile(sourcePath, destPath) {
  const key = backupEncryptionKey();
  const iv = crypto.randomBytes(ENCRYPTION_IV_LENGTH);
  const cipher = crypto.createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  const plaintext = fs.readFileSync(sourcePath);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  fs.writeFileSync(destPath, Buffer.concat([iv, authTag, ciphertext]));
  return destPath;
}

/**
 * Decrypt an encrypted backup file into `destPath`.
 */
function decryptBackupFile(sourcePath, destPath) {
  const key = backupEncryptionKey();
  const payload = fs.readFileSync(sourcePath);
  if (payload.length < ENCRYPTION_IV_LENGTH + ENCRYPTION_TAG_LENGTH) {
    throw new Error(`Encrypted backup is truncated or invalid: ${path.basename(sourcePath)}`);
  }
  const iv = payload.subarray(0, ENCRYPTION_IV_LENGTH);
  const authTag = payload.subarray(ENCRYPTION_IV_LENGTH, ENCRYPTION_IV_LENGTH + ENCRYPTION_TAG_LENGTH);
  const ciphertext = payload.subarray(ENCRYPTION_IV_LENGTH + ENCRYPTION_TAG_LENGTH);
  const decipher = crypto.createDecipheriv(ENCRYPTION_ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    fs.writeFileSync(destPath, plaintext);
  } catch {
    throw new Error(
      'Failed to decrypt backup: BACKUP_ENCRYPTION_KEY does not match the key used to encrypt it'
    );
  }
  return destPath;
}

function databasePath() {
  if (process.env.DATABASE_URL?.startsWith('postgres')) {
    throw new Error('backup.js supports SQLite files only; use PostgreSQL backup tooling for DATABASE_URL');
  }
  return path.resolve(process.env.DB_PATH || path.join(__dirname, '../market.db'));
}

async function createBackup(options = {}) {
  try {
    const timestamp = new Date().toISOString().split('T')[0]; // YYYY-MM-DD format
    const backupsDir = options.backupsDir || path.join(__dirname, '../backups');
    
    // Ensure backups directory exists
    if (!fs.existsSync(backupsDir)) {
      fs.mkdirSync(backupsDir, { recursive: true });
      logger.info('Created backups directory');
    }
    
    // Determine database file path
    const dbPath = options.dbPath || databasePath();
    if (!fs.existsSync(dbPath)) {
      throw new Error(`Database file not found: ${dbPath}`);
    }
    
    const backupFileName = `market-${timestamp}.db`;
    const backupPath = path.join(backupsDir, backupFileName);
    
    // Copy database file
    fs.copyFileSync(dbPath, backupPath);

    // Encrypt the backup when a backup encryption key is configured
    if (process.env.BACKUP_ENCRYPTION_KEY || process.env.ENCRYPTION_SECRET) {
      const encryptedPath = `${backupPath}${ENCRYPTED_EXT}`;
      encryptBackupFile(backupPath, encryptedPath);
      fs.unlinkSync(backupPath);
      logger.info(`Database backup created and encrypted: ${backupFileName}${ENCRYPTED_EXT}`);
      await cleanupOldBackups(backupsDir);
      console.log(`Backup created successfully: ${backupFileName}${ENCRYPTED_EXT}`);
      console.log(`Location: ${encryptedPath}`);
      return encryptedPath;
    }
    
    logger.info(`Database backup created: ${backupFileName}`);
    
    // Clean up old backups (keep last 7)
    await cleanupOldBackups(backupsDir);
    
    console.log(`Backup created successfully: ${backupFileName}`);
    console.log(`Location: ${backupPath}`);
    return backupPath;
    
  } catch (error) {
    logger.error('Backup failed:', { error: error.message });
    console.error('Backup failed:', error.message);
    process.exit(1);
  }
}

async function cleanupOldBackups(backupsDir) {
  try {
    const files = fs.readdirSync(backupsDir);
    const backupFiles = files
      .filter(
        file =>
          file.startsWith('market-') &&
          (file.endsWith('.db') || file.endsWith(`.db${ENCRYPTED_EXT}`))
      )
      .map(file => ({
        name: file,
        path: path.join(backupsDir, file),
        mtime: fs.statSync(path.join(backupsDir, file)).mtime
      }))
      .sort((a, b) => b.mtime - a.mtime); // Sort by modification time, newest first
    
    // Keep only the last 7 backups
    if (backupFiles.length > 7) {
      const filesToDelete = backupFiles.slice(7);
      
      for (const file of filesToDelete) {
        fs.unlinkSync(file.path);
        logger.info(`Deleted old backup: ${file.name}`);
      }
      
      console.log(`Cleaned up ${filesToDelete.length} old backup(s)`);
    }
  } catch (error) {
    logger.warn('Failed to cleanup old backups:', { error: error.message });
  }
}

// Run backup if this script is executed directly
if (require.main === module) {
  createBackup();
}

module.exports = {
  createBackup,
  cleanupOldBackups,
  encryptBackupFile,
  decryptBackupFile,
  ENCRYPTED_EXT,
};
