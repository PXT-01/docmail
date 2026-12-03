import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  dataFile: path.resolve(process.cwd(), process.env.DATA_FILE || './data/mailboxes.json'),
  storageSecret: process.env.STORAGE_SECRET || '',
  defaultClientId:
    process.env.DEFAULT_CLIENT_ID || '9e5f94bc-e8a4-4e73-b8be-63364c29d753',
  defaultProtocol: (process.env.DEFAULT_PROTOCOL || 'auto').toLowerCase(),
  imapHost: process.env.IMAP_HOST || 'outlook.office365.com',
  imapPort: Number(process.env.IMAP_PORT || 993),
};
