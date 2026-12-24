import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/lib/errors.js';
import type { SafeHttpClient } from '../../src/net/safeHttp.js';
import { isAllowedByRobots, mayVisit } from '../../src/scanner/robots.js';

describe('isAllowedByRobots', () => {
  it.each([
    ['no rules at all', '', '/shoes', true],
    ['everything closed', 'User-agent: *\nDisallow: /', '/shoes', false],
    ['an empty Disallow, which closes nothing', 'User-agent: *\nDisallow:', '/shoes', true],
    ['another folder closed', 'User-agent: *\nDisallow: /cart', '/shoes', true],
    ['its folder closed', 'User-agent: *\nDisallow: /shoes', '/shoes/red?size=9', false],
    ['rules for another bot only', 'User-agent: OtherBot\nDisallow: /', '/shoes', true],
    [
      'our own rules before the general ones',
      'User-agent: *\nDisallow: /\n\nUser-agent: SEOAnalyzerBot\nDisallow: /cart',
      '/shoes',
      true,
    ],
    ['our name in other letters', 'user-AGENT: seoanalyzerbot\nDISALLOW: /', '/shoes', false],
    [
      'one group for several bots',
      'User-agent: OtherBot\nUser-agent: *\nDisallow: /',
      '/shoes',
      false,
    ],
    [
      'two groups for the same bot, combined',
      'User-agent: *\nDisallow: /a\n\nUser-agent: *\nDisallow: /b',
      '/a',
      false,
    ],
    [
      'the longest rule wins',
      'User-agent: *\nDisallow: /shop\nAllow: /shop/shoes',
      '/shop/shoes',
      true,
    ],
    [
      'the longest rule wins, in any order',
      'User-agent: *\nAllow: /shop\nDisallow: /shop/shoes',
      '/shop/shoes',
      false,
    ],
    [
      'equally long rules: allowed',
      'User-agent: *\nDisallow: /shoes\nAllow: /shoes',
      '/shoes',
      true,
    ],
    ['a wildcard', 'User-agent: *\nDisallow: /*?sort=', '/shoes?sort=price', false],
    ['an end marker that matches', 'User-agent: *\nDisallow: /*.pdf$', '/a/shoes.pdf', false],
    ['an end marker that doesn’t', 'User-agent: *\nDisallow: /*.pdf$', '/a/shoes.pdf.html', true],
    ['an end marker after a repeated ending', 'User-agent: *\nDisallow: /*ab$', '/abcab', false],
    [
      'comments and Windows line ends',
      '# hi\r\nUser-agent: * # all\r\nDisallow: /shoes # no\r\n',
      '/shoes',
      false,
    ],
    [
      'other lines inside a group',
      'User-agent: *\nCrawl-delay: 5\nSitemap: https://a.com/s.xml\nDisallow: /shoes',
      '/shoes',
      false,
    ],
    [
      'rules before any bot is named',
      'Disallow: /\nUser-agent: *\nDisallow: /cart',
      '/shoes',
      true,
    ],
    ['a path written without encoding', 'User-agent: *\nDisallow: /schön', '/sch%C3%B6n', false],
    ['encoding in lower case', 'User-agent: *\nDisallow: /sch%c3%b6n', '/sch%C3%B6n', false],
    ['an HTML page instead of rules', '<!doctype html><p>Not found</p>', '/shoes', true],
  ])('%s', (_case, robotsTxt, path, allowed) => {
    expect(isAllowedByRobots(robotsTxt, path)).toBe(allowed);
  });

  it('stays fast on a rule made to be slow', () => {
    const started = performance.now();
    const rule = `/${'*a'.repeat(5_000)}b`;
    isAllowedByRobots(`User-agent: *\nDisallow: ${rule}`, `/${'a'.repeat(2_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('mayVisit', () => {
  const answering = (answer: { status: number; body?: string } | Error) => {
    const request = vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return { status: answer.status, body: Buffer.from(answer.body ?? '') };
    });
    return { client: { request } as unknown as SafeHttpClient, request };
  };

  it('asks the page’s own site and follows its rules', async () => {
    const { client, request } = answering({
      status: 200,
      body: 'User-agent: *\nDisallow: /private',
    });
    expect(await mayVisit(client, 'https://shop.example/shoes?size=9#top')).toBe(true);
    expect(await mayVisit(client, 'https://shop.example/private/x')).toBe(false);
    expect(request).toHaveBeenCalledWith('https://shop.example/robots.txt', expect.anything());
  });

  it.each([401, 403, 404, 410])('may visit when there is no file (HTTP %i)', async (status) => {
    expect(await mayVisit(answering({ status }).client, 'https://shop.example/')).toBe(true);
  });

  it.each([
    ['the site answers with a server error', { status: 503 }],
    ['the site asks us to slow down', { status: 429 }],
    ['the file can’t be fetched', new AppError('TIMEOUT', 'The request timed out')],
  ])('stays away when %s', async (_case, answer) => {
    expect(await mayVisit(answering(answer).client, 'https://shop.example/')).toBe(false);
  });
});
