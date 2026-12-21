/**
 * Headless task that stays pending for as long as a voice call is open.
 *
 * React Native stops firing setTimeout/setInterval when the app is in the
 * background, unless a headless JS task is running. Voice mode is built from
 * timers, so without this it stops listening and answering once the user
 * leaves the app. Kotlin (CallKeepAliveService) starts the task with the call;
 * stopVoiceCall() ends it.
 */
let callOpen = false;
const waiting = new Set<() => void>();

export function setCallOpen(open: boolean): void {
  callOpen = open;
  if (!open) {
    waiting.forEach(r => r());
    waiting.clear();
  }
}

export default function callKeepAlive(): Promise<void> {
  if (!callOpen) return Promise.resolve();
  return new Promise<void>(resolve => {
    waiting.add(resolve);
  });
}
