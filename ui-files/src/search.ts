/**
 * Pure search result grouping, glob parsing, highlight splitting and status formatting
 * for `kumikit.ui-files` (issue #64).
 */

export interface SearchLineMatch {
  line: number;
  column: number;
  text: string;
}

export interface SearchFileGroup {
  path: string;
  matches: SearchLineMatch[];
}

export interface FlatSearchMatch extends SearchLineMatch {
  path: string;
}

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

export interface HighlightOptions {
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

/** Splits a comma-separated glob input into trimmed non-empty patterns. */
export function parseGlobs(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Groups flat matches by file path in deterministic first-seen order. */
export function groupSearchResults(matches: readonly FlatSearchMatch[]): SearchFileGroup[] {
  const groups: SearchFileGroup[] = [];
  const byPath = new Map<string, SearchFileGroup>();
  for (const m of matches) {
    let group = byPath.get(m.path);
    if (!group) {
      group = { path: m.path, matches: [] };
      byPath.set(m.path, group);
      groups.push(group);
    }
    group.matches.push({ line: m.line, column: m.column, text: m.text });
  }
  return groups;
}

/** Counts matches across all grouped files and produces a concise status string. */
export function summarizeSearch(
  files: readonly SearchFileGroup[],
  truncated: boolean,
  timedOut: boolean,
): string {
  const total = files.reduce((sum, f) => sum + f.matches.length, 0);
  if (total === 0) {
    return timedOut ? 'No matches before search timed out.' : 'No matches found.';
  }
  const base = `${total} ${total === 1 ? 'match' : 'matches'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  const notes: string[] = [];
  if (truncated) notes.push('more results truncated');
  if (timedOut) notes.push('timed out');
  return notes.length > 0 ? `${base} (${notes.join(', ')})` : base;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Splits `lineText` into plain and matched segments for safe DOM highlighting. */
export function splitHighlightSegments(
  lineText: string,
  query: string,
  options: HighlightOptions = {},
): HighlightSegment[] {
  if (!query) return [{ text: lineText, hit: false }];

  let pattern = options.regex ? query : escapeRegex(query);
  if (options.wholeWord) pattern = `\\b(?:${pattern})\\b`;

  let re: RegExp;
  try {
    re = new RegExp(pattern, options.caseSensitive ? 'g' : 'gi');
  } catch {
    return [{ text: lineText, hit: false }];
  }

  const out: HighlightSegment[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lineText)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    if (match.index > last) {
      out.push({ text: lineText.slice(last, match.index), hit: false });
    }
    out.push({ text: match[0], hit: true });
    last = match.index + match[0].length;
    if (out.length > 64) break;
  }

  if (last < lineText.length) {
    out.push({ text: lineText.slice(last), hit: false });
  }
  return out.length > 0 ? out : [{ text: lineText, hit: false }];
}
