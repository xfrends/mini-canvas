import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Editor } from './src/Editor';
import { clearOutgoing } from './src/files';
import { SignIn } from './src/SignIn';
import { loadAccount, saveAccount, type Account } from './src/storage';

void SplashScreen.preventAutoHideAsync();

const NOBODY: Account = { server: '', username: '', signedIn: false };

export default function App() {
  const [account, setAccount] = useState<Account | null>(null); // null = still being read
  const [url, setUrl] = useState('');

  useEffect(() => {
    clearOutgoing();
    void loadAccount().then((saved) => {
      const found = saved ?? NOBODY;
      setUrl(`${found.server}/`);
      setAccount(found);
      void SplashScreen.hideAsync();
    });
  }, []);

  const update = useCallback((next: Account) => {
    setAccount(next);
    void saveAccount(next);
  }, []);

  const signedOut = useCallback(() => {
    setAccount((now) => {
      if (!now?.signedIn) return now;
      const next = { ...now, signedIn: false };
      void saveAccount(next);
      return next;
    });
  }, []);

  if (!account) return null;
  return (
    <SafeAreaProvider>
      <StatusBar style={account.signedIn ? 'light' : 'auto'} />
      {account.signedIn ? (
        <Editor server={account.server} url={url} onSignedOut={signedOut} />
      ) : (
        <SignIn
          server={account.server}
          username={account.username}
          onSignedIn={(who, enter) => {
            setUrl(enter);
            update({ ...who, signedIn: true });
          }}
        />
      )}
    </SafeAreaProvider>
  );
}
