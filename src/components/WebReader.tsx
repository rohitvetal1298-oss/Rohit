import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { ReadRequest, completeRead, failRead, onReaderNeeded, pendingRead } from '../lib/reader';

/**
 * Offscreen browser used for pages that only exist after JavaScript runs
 * (product pages, SPAs, price widgets). Visible pages go through the fast
 * fetch+strip path in src/api/tools.ts instead — this is the fallback.
 *
 * It is deliberately 1x1 and transparent: the user never sees it, and it is
 * torn down as soon as one extraction finishes.
 */

// Waits until the page text stops growing (max ~8 s), then sends it.
const EXTRACT = `
(function () {
  var last = -1, same = 0, tries = 0;
  function read() {
    return document.body ? document.body.innerText : '';
  }
  function tick() {
    try {
      var t = read();
      same = t.length === last ? same + 1 : 0;
      last = t.length;
      tries++;
      if ((same >= 2 && t.length > 200) || tries >= 16) {
        t = t.replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 8000);
        window.ReactNativeWebView.postMessage(JSON.stringify({ ok: true, text: t }));
        return;
      }
      window.scrollTo(0, document.body ? document.body.scrollHeight : 0);
      setTimeout(tick, 500);
    } catch (e) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ ok: false, text: String(e) }));
    }
  }
  tick();
})();
true;
`;

export function WebReader() {
  const [request, setRequest] = useState<ReadRequest | null>(null);
  if (!request) return null;

  const finish = (text: string) => {
    completeRead(request.id, text);
    setRequest(null);
  };

  const fail = (msg: string) => {
    failRead(request.id, msg);
    setRequest(null);
  };

  return (
    <View style={styles.hidden} pointerEvents="none">
      <WebView
        key={request.id}
        source={{ uri: request.url }}
        style={styles.web}
        javaScriptEnabled
        domStorageEnabled
        injectedJavaScript={EXTRACT}
        onMessage={ev => {
          try {
            const data = JSON.parse(ev.nativeEvent.data);
            if (data.ok && data.text) finish(data.text);
            else fail(data.text || 'Could not read page');
          } catch {
            fail('Could not read page');
          }
        }}
        onError={() => fail('Could not load page')}
        onHttpError={e => fail(`HTTP ${e.nativeEvent.statusCode}`)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, left: -10, top: -10 },
  web: { width: 1, height: 1 },
});
