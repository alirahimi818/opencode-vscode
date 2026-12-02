/**
 * Markdown → plain text for "copy as plain text": drops the Markdown syntax (emphasis markers,
 * link targets, heading hashes, fences) but keeps the structure readable – paragraphs separated
 * by blank lines, list bullets/numbers, table cells tab-separated, code verbatim.
 * No DOM and no vscode import – runs in the webview and in node tests.
 */
import { Marked, type Token, type Tokens } from "marked";

const lexer = new Marked({ gfm: true, breaks: false });

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'"
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith("#x")) return safeCodePoint(parseInt(lower.slice(2), 16), match);
    if (lower.startsWith("#")) return safeCodePoint(parseInt(lower.slice(1), 10), match);
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function safeCodePoint(cp: number, fallback: string): string {
  try {
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : fallback;
  } catch {
    return fallback;
  }
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function inline(tokens: Token[] | undefined): string {
  if (!tokens) return "";
  let out = "";
  for (const tok of tokens) {
    switch (tok.type) {
      case "text":
        out += "tokens" in tok && tok.tokens ? inline(tok.tokens) : decodeEntities(tok.text);
        break;
      case "escape":
        out += tok.text;
        break;
      case "codespan":
        out += decodeEntities(tok.text);
        break;
      case "br":
        out += "\n";
        break;
      case "image":
        out += decodeEntities((tok as Tokens.Image).text);
        break;
      case "html":
        out += decodeEntities(stripTags(tok.text));
        break;
      case "strong":
      case "em":
      case "del":
      case "link":
        out += inline((tok as Tokens.Generic).tokens);
        break;
      default: {
        const generic = tok as Tokens.Generic;
        out += generic.tokens ? inline(generic.tokens) : decodeEntities(String(generic.text ?? ""));
      }
    }
  }
  return out;
}

function listText(list: Tokens.List): string {
  const start = typeof list.start === "number" ? list.start : 1;
  return list.items
    .map((item, i) => {
      const marker = list.ordered ? `${start + i}. ` : "• ";
      const prefix = marker + (item.task ? (item.checked ? "[x] " : "[ ] ") : "");
      const body = blocks(
        item.tokens.filter((t) => t.type !== "checkbox"),
        "\n"
      );
      // Nested content aligns under the item text, not under a task checkbox.
      const indent = " ".repeat(marker.length);
      return body
        .split("\n")
        .map((line, n) => (n === 0 ? prefix + line : line.length > 0 ? indent + line : line))
        .join("\n");
    })
    .join("\n");
}

function block(tok: Token): string | undefined {
  switch (tok.type) {
    case "space":
    case "hr":
      return undefined;
    case "code":
      return tok.text;
    case "heading":
    case "paragraph":
      return inline(tok.tokens);
    case "text":
      return "tokens" in tok && tok.tokens ? inline(tok.tokens) : decodeEntities(tok.text);
    case "blockquote":
      return blocks((tok as Tokens.Blockquote).tokens);
    case "list":
      return listText(tok as Tokens.List);
    case "table": {
      const table = tok as Tokens.Table;
      const row = (cells: Tokens.TableCell[]): string =>
        cells.map((c) => inline(c.tokens)).join("\t");
      return [row(table.header), ...table.rows.map(row)].join("\n");
    }
    case "html":
      return decodeEntities(stripTags(tok.text)).trim() || undefined;
    default: {
      const generic = tok as Tokens.Generic;
      if (generic.tokens) return inline(generic.tokens);
      return typeof generic.text === "string" ? decodeEntities(generic.text) : undefined;
    }
  }
}

function blocks(tokens: Token[], separator = "\n\n"): string {
  return tokens
    .map(block)
    .filter((s): s is string => s !== undefined && s.length > 0)
    .join(separator);
}

/** Converts Markdown source to readable plain text (no Markdown syntax left). */
export function markdownToPlainText(markdown: string): string {
  if (!markdown) return "";
  return blocks(lexer.lexer(markdown)).trim();
}
