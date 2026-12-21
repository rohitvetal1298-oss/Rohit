import {
  AUTOPILOT_CONTINUE,
  AUTOPILOT_DONE,
  appendDistinctVisibleLines,
  buildAutopilotPrompt,
  buildFollowUpPrompt,
  collapseContainedLines,
  hasChatGptGeneratingControl,
  isChatGptReplyStable,
  normalizeAccessibleText,
  parseAutopilotSignal,
  pickSendControl,
  pickComposerControl,
  isCompleteReplyCapture,
  MAX_CAPTURE_CHARS,
  stitchPages,
  stripChatGptChrome,
} from '../src/lib/talkAiResponse';

const line = (text: string, t: number, b = t + 40, l = 0) => ({ text, t, b, l, clickable: false });

describe('Talk AI ChatGPT response capture helpers', () => {
  test('normalizes whitespace for prompt anchors', () => {
    expect(normalizeAccessibleText('  Fix   my  project  ')).toBe('fix my project');
  });

  test('stitches overlapping scroll pages without repeating recent lines', () => {
    const output = ['First paragraph', 'Second paragraph'];
    appendDistinctVisibleLines(output, ['Second paragraph', 'Third paragraph']);
    expect(output).toEqual(['First paragraph', 'Second paragraph', 'Third paragraph']);
  });

  test('preserves intentionally repeated lines outside page overlap', () => {
    const output = ['Repeated heading', 'Middle', 'Repeated heading'];
    appendDistinctVisibleLines(output, ['Repeated heading', 'Final']);
    expect(output).toEqual(['Repeated heading', 'Middle', 'Repeated heading', 'Final']);
  });

  test('detects the generating control and refuses to call the reply complete', () => {
    expect(hasChatGptGeneratingControl(['Stop generating'])).toBe(true);
    expect(isChatGptReplyStable({
      lines: ['My test prompt', 'This is a long assistant response.'],
      promptAnchor: 'My test prompt', generating: true,
      digest: 'same', previousDigest: 'same', stablePolls: 5,
    })).toBe(false);
  });

  test('requires the prompt, answer text, no generating control and stable screen polls', () => {
    const base = {
      lines: ['My test prompt', 'This is the assistant answer.'],
      promptAnchor: 'My test prompt', generating: false,
      digest: 'd1', previousDigest: 'd1', stablePolls: 3,
    };
    expect(isChatGptReplyStable(base)).toBe(true);
    expect(isChatGptReplyStable({ ...base, stablePolls: 1 })).toBe(false);
    expect(isChatGptReplyStable({ ...base, lines: ['My test prompt'] })).toBe(false);
  });

  test('recognises the icon-only Stop button but not sentences containing "stop"', () => {
    expect(hasChatGptGeneratingControl(['Hello', 'Stop'])).toBe(true);
    expect(hasChatGptGeneratingControl(['Stop streaming'])).toBe(true);
    expect(hasChatGptGeneratingControl(['You can stop the server with Ctrl+C.'])).toBe(false);
  });

  test('strips ChatGPT chrome but keeps code-like lines and the status marker', () => {
    expect(stripChatGptChrome(['Answer', 'Copy', 'Share', 'my_variable', AUTOPILOT_DONE, 'Good response', 'More'])).toEqual(['Answer', 'my_variable', AUTOPILOT_DONE, 'More']);
  });

  test('autopilot prompts carry the status protocol and are unique per round', () => {
    expect(buildAutopilotPrompt('Build a todo app')).toContain(AUTOPILOT_DONE);
    expect(buildAutopilotPrompt('Build a todo app')).toContain(AUTOPILOT_CONTINUE);
    const a = buildFollowUpPrompt(2).toLowerCase().slice(0, 48);
    const b = buildFollowUpPrompt(3).toLowerCase().slice(0, 48);
    expect(a).not.toEqual(b);
  });

  test('reads the status line from the end of the reply', () => {
    expect(parseAutopilotSignal(`Part 1 done\n${AUTOPILOT_CONTINUE}`)).toBe('continue');
    expect(parseAutopilotSignal(`All finished.\n${AUTOPILOT_DONE}\nCopy\nShare`)).toBe('done');
    expect(parseAutopilotSignal('No status here at all')).toBe('none');
    // a marker echoed far above the end is ignored
    expect(parseAutopilotSignal(`${AUTOPILOT_DONE}\na\nb\nc\nd\ne`)).toBe('none');
  });

  test('keeps the container and drops merged child text', () => {
    const merged = line('First paragraph. Second paragraph.', 100, 300);
    const kids = [line('First paragraph.', 100, 180), line('Second paragraph.', 200, 300)];
    expect(collapseContainedLines([...kids, merged]).map(l => l.text)).toEqual(['First paragraph. Second paragraph.']);
    // equal text at different places is real repetition and survives
    expect(collapseContainedLines([line('Yes', 10), line('Yes', 500)])).toHaveLength(2);
  });

  test('stitches scrolled pages, removing fixed header/footer chrome and overlap', () => {
    const header = (t = 0) => line('My project chat', t);
    const page1 = [header(), line('prompt text', 100), line('Line A', 200), line('Line B', 300), line('Send prompt', 900)];
    const page2 = [header(), line('Line B', 120), line('Line C', 220), line('Line D', 320), line('Send prompt', 900)];
    expect(stitchPages([page1, page2], 2)).toEqual(['Line A', 'Line B', 'Line C', 'Line D']);
  });

  test('finds the Send button by exact label and ignores look-alikes', () => {
    expect(pickSendControl([
      { description: 'Start voice mode', clickable: true },
      { description: 'Resend', clickable: true },
      { description: 'Send prompt', clickable: true, bounds: { t: 2000 } },
    ])).toEqual({ text: '', description: 'Send prompt', bounds: { t: 2000 } });
    expect(pickSendControl([{ text: 'Send', clickable: true }])).toEqual({ text: 'Send', description: '' });
    expect(pickSendControl([{ view_id: 'com.openai.chatgpt:id/send_button', clickable: true, bounds: { l: 900, t: 1800, r: 980, b: 1880 } }])).toEqual({
      text: '', description: '', bounds: { l: 900, t: 1800, r: 980, b: 1880 },
    });
    expect(pickSendControl([{ description: 'Send prompt', editable: true }])).toBeNull();
    expect(pickSendControl([{ description: 'Send prompt', enabled: false }])).toBeNull();
    expect(pickSendControl([{ description: 'Send feedback' }])).toBeNull();
  });
});

describe('file-working replies', () => {
  test('treats in-progress banners as still generating', () => {
    expect(hasChatGptGeneratingControl(['Working…'])).toBe(true);
    expect(hasChatGptGeneratingControl(['Running tests...'])).toBe(true);
    expect(hasChatGptGeneratingControl(['Working on it is done.'])).toBe(false);
    expect(hasChatGptGeneratingControl(['I changed 3 files and ran the tests.'])).toBe(false);
  });
  test('first message tells ChatGPT to edit files and report', () => {
    expect(buildAutopilotPrompt('x task')).toMatch(/directly on the project files/);
  });
});


describe('ChatGPT composer discovery', () => {
  test('finds a composer exposed only by its hint and chooses the lowest field', () => {
    const composer = pickComposerControl([
      { hint: 'Search', editable: true, bounds: { t: 100, b: 140 } },
      { hint: 'Message ChatGPT', clickable: true, bounds: { t: 820, b: 900 } },
    ]);
    expect(composer?.hint).toBe('Message ChatGPT');
  });

  test('does not mistake disabled or password inputs for the composer', () => {
    expect(pickComposerControl([
      { hint: 'Message ChatGPT', enabled: false },
      { hint: 'Message ChatGPT', password: true },
    ])).toBeNull();
  });
});

describe('complete reply capture size guard', () => {
  test('does not mark text beyond the capture limit as complete', () => {
    expect(isCompleteReplyCapture({ textLength: MAX_CAPTURE_CHARS, reachedBottom: true, pageCount: 2, maxPages: 32 })).toBe(true);
    expect(isCompleteReplyCapture({ textLength: MAX_CAPTURE_CHARS + 1, reachedBottom: true, pageCount: 2, maxPages: 32 })).toBe(false);
  });
});

