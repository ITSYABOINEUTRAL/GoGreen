#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('../src/logger');

const ALGORITHM = 'aes-256-gcm';
const MAGIC = Buffer.from('GGBK1');
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const DEFAULT_RETENTION_DAYS = 30;

/**
 * Backup encryption key, sourced from the deployment secret manager via env.
 * BACKUP_ENCRYPTION_KEY is preferred; ENCRYPTION_SECRET is the fallback.
 */
function getBackupKeySecret() {
  const secret = process.env.BACKUP_ENCRYPTION_KEY || process.env.ENCRYPTION_SECRET;
  if (!secret) {
    throw new Error('BACKUP_ENCRYPTION_KEY (or ENCRYPTION_SECRET) env variable is not set');
  }
  return secret;
}

function deriveKey(secret, salt) {
  return crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
}

/**
 * Encrypts a file in place to `<file>.enc`.
 * Format: MAGIC(5) | salt(16) | iv(12) | authTag(16) | ciphertext
 */
function encryptBackupFile(sourcePath, destPath) {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveKey(getBackupKeySecret(), salt);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const plaintext = fs.readFileSync(sourcePath);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  fs.writeFileSync(destPath, Buffer.concat([MAGIC, salt, iv, authTag, ciphertext]), { mode: 0o600 });
  return destPath;
}

/**
 * Decrypts a backup file produced by encryptBackupFile, verifying integrity
 * (GCM auth tag) before writing the plaintext to destPath.
 */
function decryptBackupFile(sourcePath, destPath) {
  const buffer = fs.readFileSync(sourcePath);
  const headerLength = MAGIC.length + SALT_LENGTH + IV_LENGTH + AUTH_TAG_LENGTH;
  if (buffer.length < headerLength || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid encrypted backup file: bad header');
  }
  let offset = MAGIC.length;
  const salt = buffer.subarray(offset, (offset += SALT_LENGTH));
  const iv = buffer.subarray(offset, (offset += IV_LENGTH));
  const authTag = buffer.subarray(offset, (offset += AUTH_TAG_LENGTH));
  const ciphertext = buffer.subarray(offset);
  const key = deriveKey(getBackupKeySecret(), salt);
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  fs.writeFileSync(destPath, plaintext, { mode: 0o600 });
  return destPath;
}

function retentionDays() {
  const raw = process.env.BACKUP_RETENTION_DAYS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_RETENTION_DAYS;
}

function isBackupFile(file) {
  return file.startsWith('market-') && (file.endsWith('.db') || file.endsWith('.db.enc'));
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
    
    // Encrypt the backup before it leaves the host; remove the plaintext copy
    const encryptedPath = `${backupPath}.enc`;
    const encryptedTempPath = `${encryptedPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      encryptBackupFile(backupPath, encryptedTempPath);
      fs.renameSync(encryptedTempPath, encryptedPath);
    } catch (encryptionError) {
      for (const file of [encryptedTempPath, backupPath]) {
        try {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } catch {
          logger.error('Failed to remove an incomplete plaintext or encrypted backup', { file });
        }
      }
      throw encryptionError;
    }
    fs.unlinkSync(backupPath);
    
    logger.info(`Database backup created and encrypted: ${path.basename(encryptedPath)}`);
    
    // Prune expired backups, always keeping the most recent valid recovery point
    await cleanupOldBackups(backupsDir);
    
    console.log(`Backup created successfully: ${path.basename(encryptedPath)}`);
    console.log(`Location: ${encryptedPath}`);
    return encryptedPath;
    
  } catch (error) {
    logger.error('Backup failed:', { error: error.message });
    console.error('Backup failed:', error.message);
    process.exit(1);
  }
}

async function cleanupOldBackups(backupsDir, options = {}) {
  try {
    const days = options.retentionDays || retentionDays();
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const files = fs.readdirSync(backupsDir);
    const backupFiles = files
      .filter(isBackupFile)
      .map(file => ({
        name: file,
        path: path.join(backupsDir, file),
        mtime: fs.statSync(path.join(backupsDir, file)).mtime
      }))
      .sort((a, b) => b.mtime - a.mtime); // Sort by modification time, newest first
    
    // Never delete the most recent valid recovery point
    const filesToDelete = backupFiles.slice(1).filter(file => file.mtime.getTime() < cutoff);
    
    for (const file of filesToDelete) {
      fs.unlinkSync(file.path);
      logger.info(`Deleted expired backup: ${file.name}`);
    }
    
    if (filesToDelete.length) {
      console.log(`Cleaned up ${filesToDelete.length} expired backup(s)`);
    }
  } catch (error) {
    logger.warn('Failed to cleanup old backups:', { error: error.message });
  }
}

// Run backup if this script is executed directly
if (require.main === module) {
  createBackup();
}

module.exports = { createBackup, cleanupOldBackups, encryptBackupFile, decryptBackupFile };
