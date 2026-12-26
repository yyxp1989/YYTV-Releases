import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const contents = path.join(root, '.desktop', 'YYTV JavDB Login.app', 'Contents');
const executable = 'YYTV JavDB Login';
await fs.mkdir(path.join(contents, 'MacOS'), { recursive: true });
await fs.writeFile(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>${executable}</string>
  <key>CFBundleIdentifier</key><string>org.librespark.libretv.desktop.javdb-login</string>
  <key>CFBundleName</key><string>${executable}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
execFileSync('/usr/bin/swiftc', ['-O', '-parse-as-library', '-target', 'arm64-apple-macos13.0',
  '-framework', 'Cocoa', '-framework', 'WebKit', path.join(root, 'desktop/javdb-login.swift'),
  '-o', path.join(contents, 'MacOS', executable)], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', path.dirname(contents)], { stdio: 'inherit' });
console.log('Native JavDB login window compiled.');
