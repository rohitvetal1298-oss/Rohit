import { AppState, NativeModules, PermissionsAndroid } from 'react-native';

const def = (name: string, description: string, properties: any = {}, required: string[] = []) => ({
  type: 'function' as const,
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const PHONE_TOOL_DEFS = [
  def('set_torch', 'Turn the phone torch (flashlight) on or off.', { on: { type: 'boolean' } }, ['on']),
  def('get_battery', 'Battery percentage and charging state of this phone.'),
  def(
    'call_phone',
    'Place a phone call. Call only when the user asks to call. Give a contact name or a number. If several contacts match, ask the user which one.',
    { name: { type: 'string' }, number: { type: 'string' } },
  ),
];
export const PHONE_TOOL_NAMES = new Set(PHONE_TOOL_DEFS.map(t => t.function.name));

async function need(permission: any): Promise<void> {
  if (await PermissionsAndroid.check(permission)) return;
  if (AppState.currentState === 'active') {
    if ((await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED) return;
  }
  throw new Error('Permission is missing. Ask the user to unlock the phone, open the app, try again and tap Allow.');
}

export async function executePhoneTool(name: string, args: any): Promise<{ content: string }> {
  const native = NativeModules.AmitResearch;
  if (!native?.torch) throw new Error('phone tools need the new app build');

  if (name === 'set_torch') {
    const on = args?.on === true || args?.on === 'true';
    await native.torch(on);
    return { content: `Torch is ${on ? 'on' : 'off'}.` };
  }
  if (name === 'get_battery') {
    const b = await native.battery();
    return { content: `Battery ${b.percent}%${b.charging ? ', charging' : ''}.` };
  }

  let number = String(args?.number ?? '').replace(/[^\d+*#]/g, '');
  let who = number;
  if (!number) {
    const wanted = String(args?.name ?? '').trim();
    if (!wanted) throw new Error('give a contact name or a number');
    await need(PermissionsAndroid.PERMISSIONS.READ_CONTACTS);
    const found: string[] = await native.findContacts(wanted);
    if (!found.length) throw new Error(`no contact matches "${wanted}" (names may be saved in English)`);
    if (found.length > 1) {
      return { content: `Not called yet. Ask which one: ${found.map(f => f.replace('|', ' ')).join('; ')}` };
    }
    [who, number] = found[0].split('|');
  }
  await need(PermissionsAndroid.PERMISSIONS.CALL_PHONE);
  await native.placeCall(number);
  return { content: `Calling ${who}.` };
}
