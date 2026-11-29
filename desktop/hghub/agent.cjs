const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const AGENT = 'HGhubAgent.app';
const EXECUTABLE = 'Contents/MacOS/hghubx';
const DOCK_POLICY = 'accessory-at-launch';
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.hghubx.yytv-embedded</string>
  <key>CFBundleName</key><string>hghubx</string>
  <key>CFBundleExecutable</key><string>hghubx</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`;

const agentExecutable = dir => path.join(dir, AGENT, EXECUTABLE);

// Declaring the UI element in the bundle applies before AppKit starts.
async function prepareAgent(dir, source = path.join(dir, 'hghubx')) {
  const executable = agentExecutable(dir);
  if (await fs.access(executable, fs.constants.X_OK).then(() => true, () => false)) return;
  const staging = await fs.mkdtemp(path.join(dir, '.agent-'));
  try {
    const bundle = path.join(staging, AGENT);
    const file = agentExecutable(staging);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(source, file);
    await fs.chmod(file, 0o755);
    await fs.writeFile(path.join(bundle, 'Contents/Info.plist'), plist);
    await promisify(execFile)('/usr/bin/codesign', ['--force', '--sign', '-', bundle]);
    await fs.rename(bundle, path.join(dir, AGENT)).catch(async error => {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      await fs.access(executable, fs.constants.X_OK);
    });
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

module.exports = { agentExecutable, DOCK_POLICY, prepareAgent };
