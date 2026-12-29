import { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SignInError, normalizeServer, signIn } from './server';
import { useTheme, type Theme } from './theme';

interface Props {
  server: string;
  username: string;
  /** `url` is what the web view opens to get its session. */
  onSignedIn: (account: { server: string; username: string }, url: string) => void;
}

export function SignIn({ onSignedIn, ...initial }: Props) {
  const theme = useTheme();
  const [server, setServer] = useState(initial.server);
  const [username, setUsername] = useState(initial.username);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; field: 'server' | 'account' } | null>(null);
  const usernameRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  async function submit() {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const origin = normalizeServer(server);
      const name = username.trim();
      if (!name || !password) throw new SignInError('Enter your username and password.', 'account');
      const url = await signIn(origin, name, password);
      onSignedIn({ server: origin, username: name }, url);
    } catch (err) {
      setError(err instanceof SignInError ? { text: err.message, field: err.field } : { text: 'Something went wrong. Try again.', field: 'server' });
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.bg }]}>
      <KeyboardAvoidingView behavior="padding" style={styles.screen}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.form}>
            <Text style={[styles.title, { color: theme.text }]} accessibilityRole="header">
              Mini Canvas
            </Text>
            <Text style={[styles.intro, { color: theme.muted }]}>Sign in to your own server to open your designs and videos.</Text>

            <Field
              label="Server URL"
              theme={theme}
              value={server}
              onChangeText={setServer}
              placeholder="canvas.example.com"
              keyboardType="url"
              textContentType="URL"
              returnKeyType="next"
              onSubmitEditing={() => usernameRef.current?.focus()}
              error={error?.field === 'server' ? error.text : undefined}
            />
            <Field
              label="Username"
              theme={theme}
              ref={usernameRef}
              value={username}
              onChangeText={setUsername}
              autoComplete="username"
              textContentType="username"
              returnKeyType="next"
              onSubmitEditing={() => passwordRef.current?.focus()}
            />
            <Field
              label="Password"
              theme={theme}
              ref={passwordRef}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoComplete="current-password"
              textContentType="password"
              returnKeyType="go"
              onSubmitEditing={() => void submit()}
              error={error?.field === 'account' ? error.text : undefined}
            />

            <Pressable
              onPress={() => void submit()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ busy, disabled: busy }}
              style={({ pressed }) => [styles.button, { backgroundColor: theme.accent, opacity: pressed || busy ? 0.75 : 1 }]}>
              {busy ? <ActivityIndicator color={theme.accentText} /> : <Text style={[styles.buttonText, { color: theme.accentText }]}>Sign in</Text>}
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Field({ label, theme, error, ref, ...input }: TextInputProps & { label: string; theme: Theme; error?: string; ref?: React.Ref<TextInputInstance> }) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={theme.muted}
        submitBehavior="submit"
        {...input}
        style={[styles.input, { color: theme.text, backgroundColor: theme.panel, borderColor: error ? theme.danger : theme.line }]}
      />
      {error ? (
        <Text style={[styles.error, { color: theme.danger }]} accessibilityLiveRegion="polite" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  form: { width: '100%', maxWidth: 420, alignSelf: 'center' },
  title: { fontSize: 30, fontWeight: '700' },
  intro: { fontSize: 16, lineHeight: 23, marginTop: 6, marginBottom: 28 },
  field: { marginBottom: 18 },
  label: { fontSize: 15, fontWeight: '600', marginBottom: 6 },
  input: { fontSize: 17, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, height: 50 },
  error: { fontSize: 14, lineHeight: 20, marginTop: 6 },
  button: { height: 50, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  buttonText: { fontSize: 17, fontWeight: '600' },
});
