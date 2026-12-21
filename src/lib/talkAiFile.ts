import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules } from 'react-native';

const KEY = 'amitai:talk-ai:project-file:v1';

export interface TalkAiFile { uri: string; name: string; mime: string; at: number; sent: boolean }

export async function loadTalkAiFile(): Promise<TalkAiFile | null> {
  try { return JSON.parse((await AsyncStorage.getItem(KEY)) || 'null'); } catch { return null; }
}
export async function saveTalkAiFile(file: TalkAiFile | null): Promise<void> {
  if (file) await AsyncStorage.setItem(KEY, JSON.stringify(file));
  else await AsyncStorage.removeItem(KEY);
}

/** Pick the project file once; a private permanent copy is kept. Null if cancelled. */
export async function pickTalkAiFile(): Promise<TalkAiFile | null> {
  const P = require('@react-native-documents/picker');
  let picked: any;
  try {
    [picked] = await P.pick({ type: [P.types.allFiles] });
  } catch (e: any) {
    if (P.isErrorWithCode?.(e) && e.code === P.errorCodes.OPERATION_CANCELED) return null;
    throw e;
  }
  const name: string = picked.name || 'project-file';
  const [copy] = await P.keepLocalCopy({ files: [{ uri: picked.uri, fileName: name }], destination: 'documentDirectory' });
  if (copy.status !== 'success') throw new Error(copy.copyError || 'Could not save the file.');
  const file = { uri: copy.localUri, name, mime: picked.type || 'application/octet-stream', at: Date.now(), sent: false };
  await saveTalkAiFile(file);
  return file;
}

export async function shareTalkAiFile(file: TalkAiFile, pkg: string): Promise<void> {
  if (!NativeModules.AmitFileShare) throw new Error('File sharing needs a fresh app build.');
  await NativeModules.AmitFileShare.shareTo(file.uri, file.mime, pkg);
}
