import { BOT_NAME, type SafeHttpClient, type SafeResponse } from '../net/safeHttp.js';

/**
 * robots.txt (RFC 9309): whether a site allows this app to read a page.
 *
 * Asked before reading **other people's** pages. The user's own page isn't checked: they asked for
 * it to be read, and a site's rules for crawlers aren't meant to stop its owner.
 *
 * Alternative considered: the `robots-parser` package. The rules we need fit in this file, and
 * its input comes from strangers, so owning the (linear) matching is worth a few lines.
 */

const ROBOTS_LIMITS = { timeoutMs: 5_000, maxBodyBytes: 512 * 1024 } as const;

interface Rule {
  allow: boolean;
  path: string;
}

/** The rules for one bot: those naming it, otherwise those for every bot (`*`). */
function rulesFor(robotsTxt: string, bot: string): Rule[] {
  const own: Rule[] = [];
  const general: Rule[] = [];
  let ownNamed = false;
  let targets = new Set<Rule[]>();
  /** Bot names in a row share the rules that follow; a name after a rule starts a new group. */
  let namingBots = false;

  for (const line of robotsTxt.split(/\r\n|\r|\n/)) {
    const [, field = '', value = ''] = /^\s*([a-z-]+)\s*:([^#]*)/i.exec(line) ?? [];
    const text = value.trim();
    switch (field.toLowerCase()) {
      case 'user-agent':
        if (!namingBots) targets = new Set();
        namingBots = true;
        if (text === '*') targets.add(general);
        if (text.toLowerCase() === bot.toLowerCase()) {
          targets.add(own);
          ownNamed = true;
        }
        break;
      case 'allow':
      case 'disallow':
        namingBots = false;
        // An empty rule matches nothing.
        if (text === '') break;
        for (const rules of targets) {
          rules.push({ allow: field.toLowerCase() === 'allow', path: normalizePath(text) });
        }
        break;
    }
  }
  return ownNamed ? own : general;
}

/** One spelling per path: other alphabets percent-encoded, and the codes in capitals. */
function normalizePath(path: string): string {
  return path
    .replace(/[^ -~]+/gu, encodeURIComponent)
    .replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase());
}

/**
 * Whether a rule matches a path from its start. `*` stands for any text and a final `$` for the end.
 * It looks for the pieces between the stars one after another, never going back. The same rule as
 * a regular expression could be made to take minutes by whoever wrote the file.
 */
function matches(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const [start = '', ...pieces] = (anchored ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(start)) return false;
  let at = start.length;
  const last = anchored ? pieces.pop() : undefined;
  for (const piece of pieces) {
    const found = path.indexOf(piece, at);
    if (found === -1) return false;
    at = found + piece.length;
  }
  if (!anchored) return true;
  if (last === undefined) return at === path.length;
  return path.length - last.length >= at && path.endsWith(last);
}

/** The longest matching rule decides; between equally long ones, the one that allows. */
export function isAllowedByRobots(robotsTxt: string, path: string, bot = BOT_NAME): boolean {
  const target = normalizePath(path);
  let decision: Rule | null = null;
  for (const rule of rulesFor(robotsTxt, bot)) {
    const beats =
      decision === null ||
      rule.path.length > decision.path.length ||
      (rule.path.length === decision.path.length && rule.allow);
    if (beats && matches(rule.path, target)) decision = rule;
  }
  return decision?.allow ?? true;
}

/**
 * Fetches the site's robots.txt and applies it to the page. As in the RFC, a site without the file
 * (4xx) allows everything, and one that can't answer (5xx, no connection) allows nothing. "Too
 * many requests" also means stay away.
 */
export async function mayVisit(client: SafeHttpClient, url: string): Promise<boolean> {
  const { origin, pathname, search } = new URL(url);
  let response: SafeResponse;
  try {
    response = await client.request(`${origin}/robots.txt`, ROBOTS_LIMITS);
  } catch {
    return false;
  }
  const { status, body } = response;
  if (status >= 500 || status === 429) return false;
  if (status >= 400) return true;
  return isAllowedByRobots(new TextDecoder().decode(body), pathname + search);
}
