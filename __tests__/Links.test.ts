import { extractUrls, isPrivateTelegramLink, readableUrl } from '../src/lib/links';
import { summarizeMessage } from '../src/lib/telegramCore';

describe('links', () => {
  test('finds plain links and strips trailing punctuation', () => {
    expect(extractUrls('देखो https://example.com/a?b=1, और (http://x.org/y).')).toEqual([
      'https://example.com/a?b=1',
      'http://x.org/y',
    ]);
  });

  test('finds a link hidden behind words (text-link entity)', () => {
    const urls = extractUrls('यहाँ क्लिक करो', [{ className: 'MessageEntityTextUrl', url: 'https://hidden.example/doc', offset: 0, length: 5 }]);
    expect(urls).toEqual(['https://hidden.example/doc']);
  });

  test('de-duplicates and ignores non-http schemes', () => {
    const urls = extractUrls('https://a.com https://a.com', [{ url: 'tg://resolve?domain=x' }, { url: 'https://a.com' }]);
    expect(urls).toEqual(['https://a.com']);
  });

  test('t.me post links map to the plain-HTML /s/ page', () => {
    expect(readableUrl('https://t.me/upsc_channel/1234')).toBe('https://t.me/s/upsc_channel/1234');
    expect(readableUrl('https://t.me/s/upsc_channel/1234')).toBe('https://t.me/s/upsc_channel/1234');
    expect(readableUrl('https://example.com/x')).toBe('https://example.com/x');
  });

  test('private Telegram links are recognised', () => {
    expect(isPrivateTelegramLink('https://t.me/c/123456/7')).toBe(true);
    expect(isPrivateTelegramLink('https://t.me/+AbCdEf')).toBe(true);
    expect(isPrivateTelegramLink('https://t.me/upsc_channel/9')).toBe(false);
  });

  test('summarizeMessage keeps hidden links even when the text is long', () => {
    const line = summarizeMessage({
      date: 1_700_000_000,
      message: 'क ' + 'x'.repeat(2000),
      entities: [{ className: 'MessageEntityTextUrl', url: 'https://hidden.example/doc', offset: 0, length: 1 }],
    });
    expect(line).toContain('links: https://hidden.example/doc');
  });
});
