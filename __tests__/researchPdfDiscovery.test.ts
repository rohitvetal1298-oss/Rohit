import { extractPdfLinks } from '../src/api/tools';

describe('third-party PDF discovery', () => {
  test('finds PDF links without a .pdf extension when the anchor identifies a download', () => {
    const html = '<a href="/download?id=123" class="btn download">Download question paper</a>';
    expect(extractPdfLinks(html, 'https://example.edu/archive/')).toEqual([
      { url: 'https://example.edu/download?id=123', title: 'href="/download?id=123" class="btn download" Download question paper' },
    ]);
  });

  test('finds PDF viewer/embed targets and resolves relative URLs', () => {
    const html = '<iframe src="../files/view?id=7" title="PDF viewer"></iframe>';
    expect(extractPdfLinks(html, 'https://university.example.in/archive/2024/')).toEqual([
      { url: 'https://university.example.in/archive/files/view?id=7', title: 'src="../files/view?id=7" title="PDF viewer"' },
    ]);
  });

  test('ignores ordinary links without document cues', () => {
    const html = '<a href="/about">About us</a><a href="/notice.pdf">Notice</a>';
    expect(extractPdfLinks(html, 'https://example.org')).toEqual([
      { url: 'https://example.org/notice.pdf', title: 'href="/notice.pdf" Notice' },
    ]);
  });
});
