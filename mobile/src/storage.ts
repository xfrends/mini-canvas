/** What the app remembers: the server and the username. Never the password. */
import * as SecureStore from 'expo-secure-store';

export interface Account {
  server: string;
  username: string;
  /** False after signing out: the sign-in screen comes first, already filled in. */
  signedIn: boolean;
}

const KEY = 'account';

export async function loadAccount(): Promise<Account | null> {
  try {
    return JSON.parse((await SecureStore.getItemAsync(KEY)) ?? 'null') as Account | null;
  } catch {
    return null;
  }
}

export async function saveAccount(account: Account): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, JSON.stringify(account));
  } catch {
    /* not remembered: it has to be typed again next time */
  }
}
