/**
 * React Native WebSocket adapter for GramJS's `websocket`.w3cwebsocket import.
 * Resolve the native implementation lazily from either globalThis or window:
 * some Android/Hermes shells expose it on window only.
 */
function getNativeWebSocket() {
  const root = typeof globalThis !== 'undefined' ? globalThis : {};
  const WS = root.WebSocket || (root.window && root.window.WebSocket);
  if (typeof WS !== 'function') {
    throw new Error('React Native WebSocket is unavailable. Enable the native WebSocket implementation before Telegram sign-in.');
  }
  return WS;
}

class W3C {
  constructor(url, protocols) {
    const WS = getNativeWebSocket();
    const socket = protocols === undefined ? new WS(url) : new WS(url, protocols);
    socket.binaryType = 'arraybuffer';
    return socket;
  }
}
module.exports = { w3cwebsocket: W3C };
