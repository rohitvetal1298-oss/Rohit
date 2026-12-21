import { extractReadable } from '../src/api/tools';

const story = 'This is the real story sentence. '.repeat(40);

describe('extractReadable', () => {
  test('prefers the article over surrounding noise', () => {
    const out = extractReadable(`<div>Menu junk</div><article><p>${story}</p></article>`);
    expect(out).not.toContain('Menu junk');
  });

  test('uses JSON-LD articleBody when the HTML is an empty shell', () => {
    const ld = JSON.stringify({ '@type': 'NewsArticle', articleBody: story });
    const out = extractReadable(`<script type="application/ld+json">${ld}</script><div id="app"></div>`);
    expect(out).toContain('real story');
  });

  test('leaves paywalled JSON-LD alone', () => {
    const ld = JSON.stringify({ isAccessibleForFree: false, articleBody: story });
    const out = extractReadable(`<script type="application/ld+json">${ld}</script><p>Subscribe</p>`);
    expect(out).not.toContain('real story');
  });
});
