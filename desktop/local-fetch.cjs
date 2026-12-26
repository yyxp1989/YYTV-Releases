// Stream desktop loopback traffic through Chromium. Node's bundled Undici can
// assert when a peer closes while its HTTP parser is paused by backpressure.
function localFetch(input, options = {}) {
  return require('electron').net.fetch(input, {
    ...options,
    bypassCustomProtocolHandlers: true,
  });
}

module.exports = { localFetch };
