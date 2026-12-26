const fs = require('node:fs/promises');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const TOKEN = /^[a-f0-9]{64}$/;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

function owned(info) {
  return typeof process.getuid !== 'function' || info.uid === process.getuid();
}

async function readPrivateFile(file, limit) {
  let handle;
  try {
    handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || !owned(info) || (info.mode & 0o077) || info.nlink !== 1 || info.size > limit) {
      throw new Error('Unsafe local session file');
    }
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read({ buffer: bytes, length: bytes.length, position: 0 });
    if (bytesRead !== info.size) throw new Error('Incomplete local session file');
    return bytes.subarray(0, bytesRead);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

async function checkDirectory(directory, create) {
  if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  for (const candidate of [path.dirname(directory), directory]) {
    const info = await fs.lstat(candidate).catch(error => {
      if (error.code === 'ENOENT' && !create) return null;
      throw error;
    });
    if (!info) return false;
    if (!info.isDirectory() || !owned(info) || (info.mode & 0o022)) throw new Error('Unsafe local session directory');
    if (candidate === directory && (info.mode & 0o077)) {
      if (!create) throw new Error('Unsafe local session directory');
      await fs.chmod(directory, 0o700);
    }
  }
  return true;
}

class FriendsSession {
  constructor({ directory, origin, legacyFile }) {
    this.directory = directory;
    this.origin = origin;
    this.legacyFile = legacyFile;
    this.file = path.join(directory, 'session.json');
    this.keyFile = path.join(directory, 'session.key');
  }

  async load() {
    const local = await checkDirectory(this.directory, false) && await readPrivateFile(this.file, 4096);
    if (local) {
      const value = JSON.parse(local.toString('utf8'));
      if (value.version !== 1) throw new Error('Unsupported local session format');
      if (value.origin !== this.origin) return { token: null, signedOut: true };
      if (value.sealed === null) return { token: null, signedOut: true, expired: value.expired === true };
      if (typeof value.sealed !== 'string') throw new Error('Invalid local session');
      const key = await this.readKey();
      const sealed = Buffer.from(value.sealed, 'base64');
      if (!key || sealed.length !== IV_BYTES + TAG_BYTES + 64) throw new Error('Incomplete local session');
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV_BYTES));
      decipher.setAAD(Buffer.from(this.origin));
      decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      const token = Buffer.concat([decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('ascii');
      if (!TOKEN.test(token)) throw new Error('Invalid local session');
      return { token, signedOut: false };
    }
    // Preserve the old encrypted file. Its presence offers sign-in without creating a second account.
    const legacy = this.legacyFile && await fs.lstat(this.legacyFile).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return { token: null, signedOut: Boolean(legacy) };
  }

  async readKey() {
    const key = await readPrivateFile(this.keyFile, KEY_BYTES);
    if (key && key.length !== KEY_BYTES) throw new Error('Invalid local session key');
    return key;
  }

  async keyForWrite() {
    const existing = await this.readKey();
    if (existing) return existing;
    const key = randomBytes(KEY_BYTES);
    try {
      await fs.writeFile(this.keyFile, key, { flag: 'wx', mode: 0o600 });
      return key;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const concurrent = await this.readKey();
      if (!concurrent) throw error;
      return concurrent;
    }
  }

  async save(token, expired = false) {
    await checkDirectory(this.directory, true);
    let sealed = null;
    if (token !== null) {
      if (!TOKEN.test(token)) throw new Error('Invalid local session');
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', await this.keyForWrite(), iv);
      cipher.setAAD(Buffer.from(this.origin));
      const encrypted = Buffer.concat([cipher.update(token, 'ascii'), cipher.final()]);
      sealed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    }
    const temporary = this.file + '.' + randomBytes(8).toString('hex');
    try {
      await fs.writeFile(temporary, JSON.stringify({ version: 1, origin: this.origin, sealed, ...(expired && { expired: true }) }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, this.file);
    } finally { await fs.rm(temporary, { force: true }); }
  }
}

module.exports = { FriendsSession, TOKEN };
