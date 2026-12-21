import { NativeModules } from 'react-native';

/** Replies in progress, by chat id. The headless task stays pending while any remain. */
const active = new Set<string>();
let waiting: (() => void)[] = [];

export function beginResearch(id: string): void {
  active.add(id);
  NativeModules.AmitResearch?.start();
}

export function endResearch(id: string): void {
  active.delete(id);
  if (!active.size) {
    waiting.forEach(r => r());
    waiting = [];
  }
}

export default function researchTask(): Promise<void> {
  if (!active.size) return Promise.resolve();
  return new Promise<void>(resolve => {
    waiting.push(resolve);
  });
}
