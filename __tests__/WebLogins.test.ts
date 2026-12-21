import { normalizeLoginHost, validateLoginForm } from '../src/lib/webLogins';

describe('web logins', () => {
  it('turns any website input into the bare host', () => {
    expect(normalizeLoginHost('https://www.Example.com/login?x=1')).toBe('example.com');
    expect(normalizeLoginHost('example.com/path')).toBe('example.com');
    expect(normalizeLoginHost('accounts.example.com')).toBe('accounts.example.com');
  });
  it('rejects things that are not a website', () => {
    expect(normalizeLoginHost('')).toBeNull();
    expect(normalizeLoginHost('localhost')).toBeNull();
    expect(normalizeLoginHost('ftp://example.com')).toBeNull();
    expect(normalizeLoginHost('not a site')).toBeNull();
  });
  it('validates the form before anything reaches the native vault', () => {
    expect(validateLoginForm('example.com', 'amit', 'pw')).toBeNull();
    expect(validateLoginForm('', 'amit', 'pw')).toMatch(/website/i);
    expect(validateLoginForm('example.com', ' ', 'pw')).toMatch(/username/i);
    expect(validateLoginForm('example.com', 'amit', '')).toMatch(/password/i);
  });
});
