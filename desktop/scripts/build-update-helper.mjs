import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const trust = JSON.parse(await fs.readFile(path.join(root, 'desktop/update-trust.json'), 'utf8'));
if (!/^[A-Za-z0-9+/]{43}=$/.test(trust.rawPublicKey) || !/^[a-z0-9-]+$/.test(trust.keyId)) throw new Error('Invalid update public key');
await fs.mkdir(path.join(root, '.desktop'), { recursive: true });
const source = (await fs.readFile(path.join(root, 'desktop/update-helper.swift'), 'utf8')).replace('__YYTV_UPDATE_PUBLIC_KEY__', trust.rawPublicKey).replace('__YYTV_UPDATE_KEY_ID__', trust.keyId);
const work = path.join(root, '.desktop/update-helper-build');
await fs.mkdir(work, { recursive: true });
const generated = path.join(work, 'main.swift');
await fs.writeFile(generated, source);
const helper = path.join(root, '.desktop/YYTV Update Helper');
execFileSync('/usr/bin/swiftc', ['-O', '-target', 'arm64-apple-macos13.0', generated, path.join(root, 'desktop/update-profile-snapshot.swift'), '-o', helper], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', helper], { stdio: 'inherit' });
console.log('Native update helper compiled with pinned release verification key.');
