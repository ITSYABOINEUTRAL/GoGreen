-- Persist farmer verification state and submitted verification documents.
ALTER TABLE users ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE users ADD COLUMN verification_docs TEXT;

UPDATE users
SET verification_status = 'verified'
WHERE verified = TRUE;
