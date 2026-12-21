/**
 * Numbered taps (get_screen_marks / tap_index / batch_actions) and the fallback
 * to the old tools.
 *
 * The native module is faked: what is tested is the contract the model sees
 * (validation first, one envelope, stop at the first failure, old tools still
 * there when numbering is missing).
 */

import { NativeModules } from 'react-native';

const env = (action: string, status: string, data: any = {}, message = 'm', code: string | null = null) =>
  JSON.stringify({
    status,
    ok: status === 'success',
    action,
    message,
    error_code: code,
    changed: status === 'success' ? true : null,
    duration_ms: 5,
    at: Date.now(),
    data,
  });

const LIST = {
  package: 'com.google.android.youtube',
  digest: 'd1',
  count: 2,
  lines: ['[1] ImageButton "Search" clickable (900,120)', '[2] Button "Home" clickable (100,2200)'],
  elements: [
    { index: 1, label: 'Search', x: 900, y: 120 },
    { index: 2, label: 'Home', x: 100, y: 2200 },
  ],
  texts: ['Trending'],
};

function fakeNative(over: Record<string, any> = {}) {
  return {
    screenMarks: jest.fn(async () => env('get_screen_marks', 'success', LIST)),
    tapIndex: jest.fn(async (i: number) => env('tap_index', 'success', { index: i, screen: LIST })),
    tapElement: jest.fn(async () => env('tap_element', 'success', {})),
    typeText: jest.fn(async () => env('type_text', 'success', { chars: 4 })),
    scrollScreen: jest.fn(async () => env('scroll_screen', 'success', {})),
    pressBack: jest.fn(async () => env('press_back', 'success', {})),
    clickableElements: jest.fn(async () => env('get_clickable_elements', 'success', { elements: [{ index: 1 }] }, '1 clickable element on screen.')),
    ...over,
  };
}

let T: typeof import('../src/lib/automationTools');
const parse = (r: { content: string }) => JSON.parse(r.content);

function install(native: any) {
  jest.resetModules();
  (NativeModules as any).AmitAutomation = native;
  require('../src/lib/automation');
  T = require('../src/lib/automationTools');
}

afterEach(() => {
  delete (NativeModules as any).AmitAutomation;
});

describe('get_screen_marks and tap_index', () => {
  test('are advertised next to the old tools, which are all still there', () => {
    install(fakeNative());
    const names = T.AUTOMATION_TOOL_DEFS.map(d => d.function.name);
    for (const n of ['get_screen_marks', 'tap_index', 'batch_actions', 'tap_element', 'tap_at', 'get_clickable_elements', 'get_screen_content']) {
      expect(names).toContain(n);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  test('get_screen_marks returns the numbered list', async () => {
    const n = fakeNative();
    install(n);
    const r = parse(await T.executeAutomationTool('get_screen_marks', { limit: 500 }));
    expect(r.ok).toBe(true);
    expect(r.data.elements[0].index).toBe(1);
    expect(n.screenMarks).toHaveBeenCalledWith(120); // clamped
  });

  test('tap_index validates before touching the phone', async () => {
    const n = fakeNative();
    install(n);
    for (const bad of [{}, { index: 0 }, { index: -2 }, { index: 1.5 }, { index: 'x' }]) {
      expect(parse(await T.executeAutomationTool('tap_index', bad)).error_code).toBe('invalid_argument');
    }
    expect(n.tapIndex).not.toHaveBeenCalled();
  });

  test('tap_index passes the number and the new list comes back', async () => {
    const n = fakeNative();
    install(n);
    const r = parse(await T.executeAutomationTool('tap_index', { index: 2 }));
    expect(r.ok).toBe(true);
    expect(n.tapIndex).toHaveBeenCalledWith(2, false);
    expect(r.data.screen.count).toBe(2);
  });

  test('a stale mark is reported as failed with the fresh list, never as success', async () => {
    const n = fakeNative({
      tapIndex: jest.fn(async () => env('tap_index', 'failed', LIST, 'gone', 'mark_stale')),
    });
    install(n);
    const r = parse(await T.executeAutomationTool('tap_index', { index: 1 }));
    expect(r.ok).toBe(false);
    expect(r.error_code).toBe('mark_stale');
    expect(r.data.elements).toHaveLength(2);
  });
});

describe('fallback to the old tools', () => {
  test('an older native build without numbering: get_screen_marks gives the clickable list', async () => {
    const n = fakeNative();
    delete (n as any).screenMarks;
    delete (n as any).tapIndex;
    install(n);
    const r = parse(await T.executeAutomationTool('get_screen_marks', {}));
    expect(n.clickableElements).toHaveBeenCalled();
    expect(r.message).toMatch(/tap_element or tap_at/);
    const t = parse(await T.executeAutomationTool('tap_index', { index: 1 }));
    expect(t.ok).toBe(false);
    expect(t.error_code).toBe('not_available');
    expect(t.message).toMatch(/tap_element or tap_at/);
  });

  test('the old tools still work exactly as before', async () => {
    const n = fakeNative();
    install(n);
    expect(parse(await T.executeAutomationTool('tap_element', { text: 'Search' })).ok).toBe(true);
    expect(n.tapElement).toHaveBeenCalledWith('Search', null);
  });

  test('the prompt teaches the fast path AND keeps the old fallback order', () => {
    install(fakeNative());
    const p = T.AUTOMATION_SYSTEM_PROMPT;
    expect(p).toMatch(/get_screen_marks/);
    expect(p).toMatch(/tap_index/);
    expect(p).toMatch(/use the older tools exactly as in rule 3/);
    expect(p).toMatch(/tap_element with the content description/);
    expect(p).toMatch(/tap_at with the centre/);
  });
});

describe('batch_actions', () => {
  test('runs the steps in order through the normal tools', async () => {
    const n = fakeNative();
    install(n);
    const r = parse(
      await T.executeAutomationTool('batch_actions', {
        steps: [
          { tool: 'tap_index', index: 1 },
          { tool: 'type_text', text: 'lofi', submit: true },
          { tool: 'tap_element', args: { text: 'Lofi girl' } }, // nested args are still tolerated
        ],
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.data.completed).toBe(3);
    expect(n.tapIndex).toHaveBeenCalledWith(1, false);
    expect(n.typeText).toHaveBeenCalledWith('lofi', true);
    expect(n.tapElement).toHaveBeenCalledWith('Lofi girl', null);
  });

  test('stops at the first step that is not a success and says where', async () => {
    const n = fakeNative({
      typeText: jest.fn(async () => env('type_text', 'failed', {}, 'no box', 'no_focus')),
    });
    install(n);
    const r = parse(
      await T.executeAutomationTool('batch_actions', {
        steps: [
          { tool: 'tap_index', args: { index: 1 } },
          { tool: 'type_text', args: { text: 'x' } },
          { tool: 'tap_element', args: { text: 'Go' } },
        ],
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.error_code).toBe('batch_stopped');
    expect(r.data.completed).toBe(1);
    expect(r.message).toMatch(/step 2 of 3/);
    expect(n.tapElement).not.toHaveBeenCalled();
  });

  test('a blocked step keeps its blocked status', async () => {
    const n = fakeNative({
      tapElement: jest.fn(async () => env('tap_element', 'blocked', {}, 'confirm first', 'confirmation_required')),
    });
    install(n);
    const r = parse(await T.executeAutomationTool('batch_actions', { steps: [{ tool: 'tap_element', args: { text: 'Delete' } }] }));
    expect(r.status).toBe('blocked');
  });

  test('refuses a bad plan before touching the phone', async () => {
    const n = fakeNative();
    install(n);
    const cases: any[] = [
      {},
      { steps: [] },
      { steps: [{ tool: 'stop_automation' }] },
      { steps: [{ tool: 'request_user_confirmation', args: {} }] },
      { steps: [{ tool: 'batch_actions', args: {} }] },
      { steps: [{ tool: 'type_text', args: { text: 'a' } }, { tool: 'tap_index', args: { index: 2 } }] },
      { steps: Array.from({ length: 9 }, () => ({ tool: 'press_back' })) },
    ];
    for (const c of cases) {
      const r = parse(await T.executeAutomationTool('batch_actions', c));
      expect(r.ok).toBe(false);
      expect(r.error_code).toBe('invalid_argument');
    }
    expect(n.typeText).not.toHaveBeenCalled();
    expect(n.tapIndex).not.toHaveBeenCalled();
    expect(n.pressBack).not.toHaveBeenCalled();
  });

  test('step arguments are validated by the same rules as a single call', async () => {
    const n = fakeNative();
    install(n);
    const r = parse(await T.executeAutomationTool('batch_actions', { steps: [{ tool: 'scroll_screen', args: { direction: 'sideways' } }] }));
    expect(r.ok).toBe(false);
    expect(r.data.stopped_at.error_code).toBe('invalid_argument');
    expect(n.scrollScreen).not.toHaveBeenCalled();
  });
});


describe('both live modes get the new tools', () => {
  const NEW = ['get_screen_marks', 'tap_index', 'batch_actions'];
  const settings = () => {
    const { DEFAULT_SETTINGS } = require('../src/types');
    return { ...DEFAULT_SETTINGS, actionMode: true, toolsAutomation: true };
  };

  test('Standard live (lean executor) advertises them and can run them', async () => {
    const n = fakeNative();
    install(n);
    const { makeExecutor } = require('../src/lib/agentTools');
    const exec = makeExecutor(settings(), { lean: true });
    const names = exec.tools.map((t: any) => t.function.name);
    for (const x of NEW) expect(names).toContain(x);
    const r = parse(await exec.execute('tap_index', { index: 2 }));
    expect(r.ok).toBe(true);
    expect(n.tapIndex).toHaveBeenCalledWith(2, false);
  });

  test('Gemini Live declarations carry them, with schemas Gemini accepts', () => {
    install(fakeNative());
    const { makeExecutor } = require('../src/lib/agentTools');
    const { toGeminiFunctionDeclarations } = require('../src/lib/geminiLiveTools');
    const exec = makeExecutor(settings(), { lean: true });
    const decl = toGeminiFunctionDeclarations(exec.tools)[0].functionDeclarations;
    const names = decl.map((d: any) => d.name);
    for (const x of NEW) expect(names).toContain(x);

    // Gemini rejects the whole Live setup for an OBJECT schema without properties below the root.
    const bad: string[] = [];
    const walk = (node: any, path: string, root: boolean) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'object' && !root && !Object.keys(node.properties ?? {}).length) bad.push(path);
      for (const [k, v] of Object.entries(node.properties ?? {})) walk(v, `${path}.${k}`, false);
      if (node.items) walk(node.items, `${path}[]`, false);
    };
    for (const d of decl) walk(d.parameters, d.name, true);
    expect(bad).toEqual([]);
  });

  test('look_at_screen can ask for a marked picture (Gemini Live only)', () => {
    install(fakeNative());
    const SV = require('../src/lib/screenVision');
    const look = SV.SKYDIVE_TOOL_DEFS.find((d: any) => d.function.name === 'look_at_screen');
    expect(look.function.parameters.properties.marked.type).toBe('boolean');
  });
});
