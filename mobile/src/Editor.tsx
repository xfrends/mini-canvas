import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, KeyboardAvoidingView, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { download, offer, receivePart, type FilePart } from './files';
import { originOf, pathOf } from './server';
import { useTheme } from './theme';

/** The web app's top bar is dark in both themes; the status bar area continues it. */
export const TOP_BAR = '#1b1c1f';

type Message = ({ type: 'file' } & FilePart) | { type: 'download'; url: string; name: string } | { type: 'back' };

/** Runs in every page: the page itself does not zoom (the canvas does), and Back asks the page first. */
const PAGE_SCRIPT = `(function () {
  var viewport = document.querySelector('meta[name="viewport"]');
  if (viewport) viewport.content = 'width=device-width, initial-scale=1, maximum-scale=1';
  window.__appBack = function () {
    var popover = document.querySelector(':popover-open');
    if (popover) return popover.hidePopover();
    var dialogs = document.querySelectorAll('dialog[open]');
    if (dialogs.length) {
      var dialog = dialogs[dialogs.length - 1];
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      return;
    }
    if (!document.dispatchEvent(new CustomEvent('mini-canvas:back', { cancelable: true }))) return;
    window.ReactNativeWebView.postMessage('{"type":"back"}');
  };
})();
true;`;

interface Props {
  server: string;
  /** Opened first: the sign-in ticket, or the start page. */
  url: string;
  /** The server has no session for us (signed out, or it ended). */
  onSignedOut: () => void;
}

export function Editor({ server, url, onSignedOut }: Props) {
  const theme = useTheme();
  const web = useRef<WebView<object>>(null);
  const canGoBack = useRef(false);
  const [start, setStart] = useState(url);
  const [failed, setFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (failed) return false;
      web.current?.injectJavaScript('window.__appBack ? window.__appBack() : window.ReactNativeWebView.postMessage(\'{"type":"back"}\'); true;');
      return true;
    });
    return () => subscription.remove();
  }, [failed]);

  /** What the page may open here: only this server. Anything else goes to the browser. */
  const allow = useCallback(
    (target: string, top: boolean) => {
      if (target === 'about:blank' || !top) return true;
      if (originOf(target) === server) {
        if (pathOf(target) !== '/login') return true;
        onSignedOut();
        return false;
      }
      if (/^(https?|mailto):/i.test(target)) void Linking.openURL(target).catch(() => undefined);
      return false;
    },
    [server, onSignedOut],
  );

  async function onMessage(event: WebViewMessageEvent) {
    if (originOf(event.nativeEvent.url) !== server) return;
    let message: Message;
    try {
      message = JSON.parse(event.nativeEvent.data) as Message;
    } catch {
      return;
    }
    try {
      if (message.type === 'back') {
        if (canGoBack.current) web.current?.goBack();
        else BackHandler.exitApp();
      } else if (message.type === 'file') {
        const file = receivePart(message);
        if (file) offer(file, message.mime || 'application/octet-stream');
      } else if (message.type === 'download' && originOf(message.url) === server) {
        setDownloading(true);
        offer(await download(message.url, message.name), 'video/mp4');
      }
    } catch {
      Alert.alert('The file could not be saved', 'Check your connection and the free space on this device, then try again.');
    } finally {
      if (message.type === 'download') setDownloading(false);
    }
  }

  function retry() {
    setStart(`${server}/`); // a sign-in ticket works only once
    setFailed(false);
  }

  if (failed) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: theme.bg }]}>
        <Text style={[styles.title, { color: theme.text }]}>Can’t reach your server</Text>
        <Text style={[styles.detail, { color: theme.muted }]}>{server}</Text>
        <Pressable accessibilityRole="button" onPress={retry} style={[styles.button, { backgroundColor: theme.accent }]}>
          <Text style={[styles.buttonText, { color: theme.accentText }]}>Try again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onSignedOut} style={styles.button}>
          <Text style={[styles.buttonText, { color: theme.accent }]}>Use another server</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: TOP_BAR }]}>
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        <WebView<object>
          ref={web}
          source={{ uri: start }}
          style={{ flex: 1, backgroundColor: theme.bg }}
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={(request) => allow(request.url, request.isTopFrame !== false)}
          onOpenWindow={(event) => {
            const target = event.nativeEvent.targetUrl;
            if (allow(target, true)) web.current?.injectJavaScript(`location.href = ${JSON.stringify(target)}; true;`);
          }}
          onNavigationStateChange={(state) => {
            canGoBack.current = state.canGoBack;
            // Android does not ask about redirects, so the sign-in page is also caught here.
            if (originOf(state.url) === server && pathOf(state.url) === '/login') onSignedOut();
          }}
          onMessage={(event) => void onMessage(event)}
          onError={() => setFailed(true)}
          onHttpError={({ nativeEvent }) => {
            // The proxy is up, the server is not. Requests made by an open page are its own to retry.
            if (nativeEvent.statusCode >= 502 && nativeEvent.statusCode <= 504 && !pathOf(nativeEvent.url).startsWith('/api/')) setFailed(true);
          }}
          // The system stopped the page to free memory: the server has the design, so load it again.
          onContentProcessDidTerminate={() => web.current?.reload()}
          onRenderProcessGone={() => web.current?.reload()}
          injectedJavaScript={PAGE_SCRIPT}
          startInLoadingState
          renderLoading={() => (
            <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: theme.bg }]}>
              <ActivityIndicator size="large" color={theme.accent} />
            </View>
          )}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          contentInsetAdjustmentBehavior="never"
          bounces={false}
          overScrollMode="never"
          setBuiltInZoomControls={false}
          textZoom={100}
          mixedContentMode="never"
          webviewDebuggingEnabled={__DEV__}
        />
        {downloading ? (
          <View style={[styles.banner, { backgroundColor: theme.panel, borderColor: theme.line }]} accessibilityLiveRegion="polite">
            <ActivityIndicator color={theme.accent} />
            <Text style={{ color: theme.text, fontSize: 15 }}>Downloading the video…</Text>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  title: { fontSize: 22, fontWeight: '700' },
  detail: { fontSize: 16, marginTop: 6, marginBottom: 24 },
  button: { height: 50, minWidth: 220, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonText: { fontSize: 17, fontWeight: '600' },
  banner: { position: 'absolute', bottom: 24, alignSelf: 'center', flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: 18, paddingVertical: 12, borderRadius: 12, borderWidth: 1 },
});
