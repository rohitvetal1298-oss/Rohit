const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * The Telegram client library (GramJS) is written for Node and browsers, so a
 * few Node core modules are mapped to phone-safe replacements. Only requests
 * made from inside node_modules/telegram (and its helpers) are remapped; the
 * app's own code resolves exactly as before.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const REAL = {
  buffer: 'buffer',
  events: 'events',
  util: 'util',
  process: 'process/browser',
  stream: 'stream-browserify',
  path: 'path-browserify',
};
const EMPTY = ['fs', 'net', 'tls', 'http', 'https', 'zlib', 'child_process', 'dns', 'readline', 'socks', 'mime'];

const config = {
  resolver: {
    resolveRequest: (context, moduleName, platform) => {
      const from = (context.originModulePath || '').replace(/\\/g, '/');
      const inLib = /node_modules\/(telegram|@cryptography|big-integer|real-cancellable-promise|store2|async-mutex|htmlparser2|node-localstorage|pako|d\.ts|websocket|socks)\//.test(from);
      if (inLib) {
        if (moduleName === 'websocket') return { type: 'sourceFile', filePath: path.resolve(__dirname, 'shims/websocket.js') };
        if (moduleName === 'crypto') return { type: 'sourceFile', filePath: path.resolve(__dirname, 'shims/crypto.js') };
        // GramJS constructs `new Semaphore()` inside TelegramBaseClient.
        // Avoid Metro/CJS interop returning an undefined named export on Android.
        // GramJS reads os.type()/os.release() while building its client.
        if (moduleName === 'os') return { type: 'sourceFile', filePath: path.resolve(__dirname, 'shims/os.js') };
        if (moduleName === 'async-mutex') return { type: 'sourceFile', filePath: path.resolve(__dirname, 'shims/async-mutex.js') };
        if (EMPTY.includes(moduleName)) return { type: 'sourceFile', filePath: path.resolve(__dirname, 'shims/empty.js') };
        if (REAL[moduleName]) return context.resolveRequest(context, REAL[moduleName], platform);
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
