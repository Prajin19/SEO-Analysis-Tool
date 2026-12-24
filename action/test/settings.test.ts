import { describe, expect, it } from 'vitest';
import { readSettings } from '../src/settings.js';

const env = (inputs: Record<string, string> = {}) => ({
  'INPUT_PREVIEW-URL': 'https://shop-git-fix.vercel.app',
  'INPUT_LIVE-URL': 'https://www.shop.com/',
  ...inputs,
});

describe('readSettings', () => {
  it('checks the home page and only warns by default', () => {
    expect(readSettings(env())).toEqual({
      previewUrl: 'https://shop-git-fix.vercel.app',
      liveUrl: 'https://www.shop.com',
      pages: ['/'],
      allowLocal: false,
      failOnNewProblems: false,
    });
  });

  it('reads one page per line, without blanks and repeats', () => {
    const { pages } = readSettings(env({ INPUT_PAGES: ' /pricing \n\n/blog?page=2\n/pricing' }));
    expect(pages).toEqual(['/pricing', '/blog?page=2']);
  });

  it('treats an empty setting like a missing one', () => {
    const empty = { INPUT_PAGES: '', 'INPUT_ALLOW-LOCAL': '', 'INPUT_VERCEL-BYPASS-SECRET': '' };
    expect(readSettings(env(empty))).toEqual(readSettings(env()));
  });

  it.each([
    [{ 'INPUT_PREVIEW-URL': '' }, /preview-url/],
    [{ 'INPUT_PREVIEW-URL': 'shop.com' }, /preview-url/],
    [{ 'INPUT_LIVE-URL': 'ftp://shop.com' }, /live-url/],
    [{ 'INPUT_LIVE-URL': 'https://shop.com/en' }, /live-url.*pages/],
    [{ 'INPUT_LIVE-URL': 'https://me:pw@shop.com' }, /live-url/],
    [{ INPUT_PAGES: 'pricing' }, /pages/],
    [{ INPUT_PAGES: '//evil.com/x' }, /pages/],
    [{ INPUT_PAGES: '/\\evil.com/x' }, /pages/],
    [{ INPUT_PAGES: '/1\n/2\n/3\n/4\n/5\n/6' }, /pages.*5/],
    [{ 'INPUT_ALLOW-LOCAL': 'yes' }, /allow-local/],
  ])('refuses %j and names the setting', (inputs, message) => {
    expect(() => readSettings(env(inputs))).toThrow(message);
  });

  it('never repeats a secret in an error, and refuses to send one unencrypted', () => {
    const inputs = {
      'INPUT_PREVIEW-URL': 'http://preview.shop.com',
      'INPUT_VERCEL-BYPASS-SECRET': 'hunter2',
    };
    expect(() => readSettings(env(inputs))).toThrow(/https/);
    expect(() => readSettings(env(inputs))).not.toThrow(/hunter2/);
  });
});
