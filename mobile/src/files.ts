/** Files coming out of the web view: received in parts or downloaded, then saved or shared. */
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Alert, Platform } from 'react-native';

/** Everything is prepared in this cache folder, emptied when the app starts. */
const root = new Directory(Paths.cache, 'outgoing');
const COPY_BYTES = 1024 * 1024;

export function clearOutgoing(): void {
  try {
    if (root.exists) root.delete();
  } catch {
    /* the system empties the cache by itself too */
  }
}

/** A new empty file with this name, in a folder of its own. */
function prepare(name: string): File {
  const dir = new Directory(root, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  dir.create({ intermediates: true });
  const safe = name.replace(/[\\/:*?"<>|%#\u0000-\u001f]+/g, ' ').replace(/^\.+/, '').trim().slice(0, 100);
  return new File(dir, safe || 'mini-canvas');
}

export interface FilePart {
  id: string;
  name: string;
  mime: string;
  data: string;
  last: boolean;
}

const receiving = new Map<string, File>();

/** Add a part sent by the page; returns the file once its last part is in. */
export function receivePart(part: FilePart): File | null {
  let file = receiving.get(part.id);
  if (!file) {
    file = prepare(part.name);
    file.create();
    receiving.set(part.id, file);
  }
  const bytes = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
  const handle = file.open();
  try {
    handle.offset = handle.size ?? 0;
    handle.writeBytesSync(bytes);
  } finally {
    handle.close();
  }
  if (!part.last) return null;
  receiving.delete(part.id);
  return file;
}

export const download = (url: string, name: string): Promise<File> => File.downloadFileAsync(url, prepare(name));

/** iOS: the share sheet, which can also save. Android: ask, since its share sheet cannot. */
export function offer(file: File, mime: string): void {
  const share = () => Sharing.shareAsync(file.uri, Platform.OS === 'android' ? { mimeType: mime, dialogTitle: file.name } : {}).catch(() => Alert.alert('Could not share the file.'));
  if (Platform.OS !== 'android') return void share();
  Alert.alert(
    'Your file is ready',
    file.name,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Share', onPress: () => void share() },
      { text: 'Save to device', onPress: () => void saveToFolder(file, mime) },
    ],
    { cancelable: true },
  );
}

async function saveToFolder(file: File, mime: string): Promise<void> {
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch {
    return; // no folder chosen
  }
  let target: File | null = null;
  try {
    target = folder.createFile(file.name, mime);
    const from = file.open(FileMode.ReadOnly);
    // Android refuses to open a file in a chosen folder for reading and writing at once.
    const to = target.open(FileMode.WriteOnly);
    try {
      // In pieces: a video may be larger than the memory the app gets.
      for (;;) {
        const bytes = await from.readBytes(COPY_BYTES);
        if (bytes.length === 0) break;
        await to.writeBytes(bytes);
      }
    } finally {
      from.close();
      to.close();
    }
    Alert.alert('Saved', file.name);
  } catch {
    try {
      target?.delete(); // no half-written file left behind
    } catch {
      /* it stays, the message below still tells */
    }
    Alert.alert('Could not save the file', 'Choose another folder, or use Share.');
  }
}
