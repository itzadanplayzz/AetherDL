// Preload: make discord.js gateway WebSocket go through the egress proxy.
// @discordjs/ws uses the `ws` package directly, which ignores proxy env vars,
// so a direct wss://gateway.discord.gg connection fails with EPROTO in this sandbox.
// Patch `ws` before discord.js loads so every WebSocket gets an HttpsProxyAgent.
try {
  const { HttpsProxyAgent } = require('https-proxy-agent');
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
  if (proxy) {
    const agent = new HttpsProxyAgent(proxy);
    const wsMod = require('ws');
    const OrigWS = wsMod.WebSocket || wsMod;
    class ProxyWS extends OrigWS {
      constructor(url, protocols, options = {}) {
        if (!options.agent) options.agent = agent;
        super(url, protocols, options);
      }
    }
    wsMod.WebSocket = ProxyWS;
    if (wsMod.default) wsMod.default = ProxyWS;
    // Also patch the module cache export itself if it is the class
    try {
      const resolved = require.resolve('ws');
      if (require.cache[resolved]) {
        const exp = require.cache[resolved].exports;
        if (typeof exp === 'function') {
          require.cache[resolved].exports = ProxyWS;
          require.cache[resolved].exports.WebSocket = ProxyWS;
        }
      }
    } catch {}
    console.log('[proxy-preload] ws patched to use egress proxy');
  } else {
    console.log('[proxy-preload] no proxy env found, ws not patched');
  }
} catch (e) {
  console.error('[proxy-preload] failed:', e.message);
}
