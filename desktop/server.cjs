// The utility process uses Electron's bundled Node runtime. No system Node is needed.
const path = require('node:path');
const parent = Number(process.env.LIBRETV_PARENT_PID);
if (parent) {
  setInterval(() => {
    try { process.kill(parent, 0); } catch { process.exit(0); }
  }, 2000).unref();
}
require(path.join(process.env.LIBRETV_SERVER_DIR, 'server.js'));
