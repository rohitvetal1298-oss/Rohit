import { DRIVE_SCOPES, DRIVE_STATE_PREFIX, escapeQ, exportMimeFor, isTextMime, summarizeFile } from '../src/lib/driveCore';
import { CAL_STATE_PREFIX } from '../src/lib/calendarCore';
import { buildAuthUrl } from '../src/lib/gmailCore';

describe('driveCore', () => {
  test('query escaping', () => {
    expect(escapeQ("it's")).toBe("it\\'s");
    expect(escapeQ('a\\b')).toBe('a\\\\b');
  });
  test('Google-native files export, plain text downloads', () => {
    expect(exportMimeFor('application/vnd.google-apps.spreadsheet')).toBe('text/csv');
    expect(exportMimeFor('application/pdf')).toBeNull();
    expect(isTextMime('text/markdown')).toBe(true);
    expect(isTextMime('image/png')).toBe(false);
  });
  test('summary line', () => {
    expect(summarizeFile({ id: 'f1', name: 'Rent', mimeType: 'application/vnd.google-apps.document', modifiedTime: 't' })).toContain('Doc');
  });
  test('own scope, own state marker, no merged grants', () => {
    const u = buildAuthUrl('x.apps.googleusercontent.com', DRIVE_STATE_PREFIX + 'a', 'c', DRIVE_SCOPES);
    expect(u).toContain(encodeURIComponent('https://www.googleapis.com/auth/drive'));
    expect(u).not.toContain('gmail');
    expect(u).not.toContain('include_granted_scopes');
    expect(DRIVE_STATE_PREFIX).toContain('~svc~');
    expect(CAL_STATE_PREFIX).toContain('~svc~');
    expect(DRIVE_STATE_PREFIX).not.toBe(CAL_STATE_PREFIX);
  });
});
