/**
 * Heuristic code detection for Markdown source, applied before rendering:
 *
 * Runs of bare lines that look like code are fenced automatically, so
 * multi-line code sent without backticks keeps its layout instead of
 * flowing into a paragraph.
 *
 * The heuristics are deliberately conservative: Markdown structure lines
 * (headings, lists, tables, quotes, links) are never touched, existing
 * fences are left exactly as they are, and 4-space-indented blocks (which
 * Markdown already renders as code) are skipped. Inline code spans are
 * left in the text – they get a small copy button after rendering instead
 * (see `decorateCodeBlocks`), so sentences stay intact.
 */

/** Opening or closing fence at the start of a line (``` or ~~~, 3+ chars). */
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

/** Line ranges [start, end) that belong to an existing fenced block (incl. the fences). */
function fencedRanges(lines: string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let open = -1;
  let char = "";
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_RE.exec(lines[i] ?? "");
    if (open === -1) {
      if (m) {
        open = i;
        char = m[1]?.[0] ?? "";
      }
    } else if (m && m[1]?.[0] === char) {
      ranges.push([open, i + 1]);
      open = -1;
    }
  }
  if (open !== -1) ranges.push([open, lines.length]); // unclosed fence (still streaming)
  return ranges;
}

function inRanges(pos: number, ranges: Array<[number, number]>): boolean {
  for (const [a, b] of ranges) if (pos >= a && pos < b) return true;
  return false;
}

/** Lines that are Markdown structure and must never be re-fenced. */
function isStructure(line: string): boolean {
  const t = line.trim();
  if (t === "") return true;
  if (/^#{1,6}\s/.test(t)) return true; // heading
  if (/^>/.test(t)) return true; // blockquote
  if (/^\|/.test(t)) return true; // table row
  if (/^([-*+]|\d{1,9}[.)])\s+/.test(t)) return true; // list item
  if (/^(-{3,}|\*{3,}|_{3,}|=+)\s*$/.test(t)) return true; // hr / setext underline
  if (/^!?\[[^\]]*\]\([^)]*\)\s*$/.test(t)) return true; // whole-line link / image
  return false;
}

/** Code words that may start a line of code (lowercase, case-sensitive on purpose). */
const RE_START_CODE =
  /^\s*(?:def|fn|func|function|const|var|import|export|package|struct|impl|trait|interface|class)\b/;

/** SQL keywords (uppercase at line start – prose "select a file" stays a sentence). */
const RE_SQL_START = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|WITH|EXPLAIN|SHOW)\s/;

/** Whole line is a common CLI command (npm, git, docker, …). */
const RE_COMMAND =
  /^\s*(?:sudo|cd|export|source|npm|pnpm|yarn|npx|git|docker|kubectl|make|pip3?|python3?|node|cargo|go|brew|apt-get|apt)\s+\S/;

/** Operators that are essentially code. */
const RE_OPERATOR = /=>|->|::|==|!=|<=|>=|&&|\|\||\+=|-=|<<|>>/;

interface Signal {
  strong: boolean;
  weak: boolean;
}

/** Per-line code signals. `strong` alone may start a run; `weak` lines only join runs. */
function signals(line: string): Signal {
  const t = line.trim();
  let strong = false;
  let weak = false;
  if (RE_OPERATOR.test(t)) strong = true;
  if (/[;{}]\s*$/.test(t)) strong = true;
  if (/^#!\S/.test(t)) strong = true; // shebang
  if (/^\s*\/\/\S/.test(line)) strong = true; // // comment
  if (/^\s*--\s/.test(line)) strong = true; // SQL comment
  if (RE_START_CODE.test(line)) strong = true;
  if (RE_SQL_START.test(line)) strong = true;
  if (RE_COMMAND.test(line)) strong = true;
  if (/^[{[]\s*[}\],;:]?\s*$/.test(t)) strong = true; // lone { } [ ] line
  if (/^<\/?[a-zA-Z][^<>]*>\s*$/.test(t)) strong = true; // HTML tag on its own line
  if (/"[^"\n]*"\s*:/.test(t)) strong = true; // JSON "key":
  if (/^\s{2,3}\S/.test(line)) weak = true; // slightly indented
  if (/[,:)\]=+|&>]\s*$/.test(t)) weak = true;
  if (/\(/.test(t)) weak = true;
  if (/^\s*return\b/.test(line)) weak = true;
  return { strong, weak };
}

/** Heuristic language guess for auto-fenced code ("" = unknown). */
export function guessLanguage(code: string): string {
  const t = code.trim();
  if (t === "") return "";
  if (/^[{[]/.test(t)) {
    try {
      JSON.parse(code);
      return "json";
    } catch {
      /* not valid JSON */
    }
  }
  if (/^#!\s*(?:\S+\/)?(?:ba|z|da|fi)?sh\b/.test(t)) return "bash";
  const nonEmpty = t.split("\n").filter((l) => l.trim() !== "");
  if (nonEmpty.length > 0 && nonEmpty.every((l) => RE_COMMAND.test(l))) return "bash";
  if (/^#include\b/.test(t)) return "cpp";
  if (/(^|\n)\s*(?:int|void|float|double|char|auto|static)\s+\w+\s*[(:]/.test(t)) return "c";
  if (/^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|WITH|EXPLAIN|SHOW)\b/i.test(t))
    return "sql";
  if (/(^|\n)\s*(?:def \w+\(|def \w+\s*$|class \w+\(|print\(|elif \w+|lambda )/.test(code))
    return "python";
  if (/(^|\n)\s*import [\w.]+\s*$/.test(code) || /(^|\n)\s*from [\w.]+ import /.test(code))
    return "python";
  if (/<\?php|->\$/.test(code)) return "php";
  if (/(^|\n)\s*(?:func \w+\(|package main|type \w+ struct)/.test(code)) return "go";
  if (/(^|\n)\s*(?:fn \w+\(|struct \w+\s*\{|impl \w+)/.test(code)) return "rust";
  if (
    /(^|\n)\s*(?:interface \w+|type \w+ = )/.test(code) ||
    /:\s*(?:string|number|boolean|void)\b/.test(code)
  )
    return "typescript";
  if (/(^|\n)\s*(?:const |var |function |class \w+|async |export default|=>)/.test(code))
    return "javascript";
  if (
    /^<\?xml|^<!DOCTYPE/i.test(t) ||
    /^<[a-zA-Z][\w.-]*[\s>/][\s\S]*<\/[a-zA-Z][\w.-]*>\s*$/.test(t)
  )
    return "html";
  return "";
}

/**
 * Fences runs of bare lines that look like code. A run is a stretch of at
 * least one strong line plus any weak lines next to it; a single line only
 * counts if it has code punctuation. The fence is indented to the run's
 * minimum indent (list items keep their block inside the item).
 */
export function fenceCodeRuns(text: string): string {
  const lines = text.split("\n");
  const ranges = fencedRanges(lines);
  const n = lines.length;
  const isCode = new Array<boolean>(n).fill(false);
  const isStrong = new Array<boolean>(n).fill(false);
  const hasPunct = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const l = lines[i] ?? "";
    if (FENCE_RE.test(l) || inRanges(i, ranges) || isStructure(l)) continue;
    const s = signals(l);
    let code = s.strong || s.weak;
    if (!code && i > 0 && isCode[i - 1]) {
      // Continuation of the code above: indented lines, or non-indented lines
      // after an "open" line (shebang, or a line ending in { ( : & | + < > …).
      const trimmed = l.trim();
      if (trimmed !== "") {
        const indent = l.length - trimmed.length;
        const prev = (lines[i - 1] ?? "").trim();
        const prevOpen = /^#!\S/.test(prev) || /[({:&|+<>]\s*$/.test(prev);
        if (indent >= 2 || prevOpen) code = true;
      }
    }
    if (code) {
      isCode[i] = true;
      isStrong[i] = s.strong;
      hasPunct[i] = /[:;{()}=<>]/.test(l.trim());
    }
  }

  const out: string[] = [];
  let i = 0;
  while (i < n) {
    if (!isCode[i]) {
      out.push(lines[i] ?? "");
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && isCode[j + 1]) j++;
    const single = i === j;
    const shebang = /^#!\S/.test((lines[i] ?? "").trim());
    const qualifies = isStrong[i] && (!single || hasPunct[i] || shebang);
    if (qualifies && j - i + 1 <= 100) {
      const run = lines.slice(i, j + 1);
      const pad = " ".repeat(Math.min(...run.map((l) => l.length - l.trimStart().length)));
      const lang = guessLanguage(run.join("\n"));
      out.push(pad + "```" + lang);
      out.push(...run);
      out.push(pad + "```");
      i = j + 1;
      continue;
    }
    out.push(lines[i] ?? "");
    i++;
  }
  return out.join("\n");
}

/** Detects and fences bare code runs in a Markdown source. */
export function autoFenceCode(text: string): string {
  return fenceCodeRuns(text);
}
