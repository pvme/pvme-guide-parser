import { parseGuide } from "./parseGuide.js";
import type { BlockNode, InlineNode, LinkNode, SourceRange } from "./types.js";

/** All offsets address one immutable original string, in UTF-16 code units. */
export interface SourceEdit { start: number; end: number; original: string; replacement: string }

function splitsPair(source: string, offset: number): boolean {
  return /[\uD800-\uDBFF]/.test(source[offset - 1] ?? "") && /[\uDC00-\uDFFF]/.test(source[offset] ?? "");
}

/** Literal replacement only; use applyInlineEdits for syntax-aware validation. */
export function applySourceEdits(source: string, edits: readonly SourceEdit[]): string {
  for (const [index, edit] of edits.entries()) {
    if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end) || edit.start < 0 || edit.end < edit.start || edit.end > source.length)
      throw new RangeError(`Edit ${index}: invalid source range`);
    if (splitsPair(source, edit.start) || splitsPair(source, edit.end)) throw new RangeError(`Edit ${index}: range splits a surrogate pair`);
    if (typeof edit.original !== "string" || typeof edit.replacement !== "string") throw new TypeError(`Edit ${index}: original and replacement must be strings`);
    if (source.slice(edit.start, edit.end) !== edit.original) throw new Error(`Edit ${index}: original text does not match source`);
  }
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    // Insertions at either boundary of another edit are deliberately ambiguous.
    if (b.start < a.end || (b.start === a.start) || (b.start === a.end && (a.start === a.end || b.start === b.end)))
      throw new Error("Edits overlap or have ambiguous insertion boundaries");
  }
  let result = source;
  for (const edit of sorted.reverse()) result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  return result;
}

export interface InlineEdit {
  kind: "text" | "link-label" | "link-url";
  /** Use the complete text node range, labelRange or urlRange from a fresh parse. */
  range: SourceRange;
  /** Interpreted text or a literal HTTP(S) URL, not Markdown. */
  replacement: string;
}

function inlineNodes(blocks: BlockNode[]): InlineNode[] {
  const result: InlineNode[] = [];
  const visitInline = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      result.push(node);
      // Labels must be addressed through the link, never as arbitrary text.
      if ("children" in node && node.type !== "link" && node.type !== "image") visitInline(node.children);
    }
  };
  for (const block of blocks) {
    if (block.type === "list") for (const item of block.items) result.push(...inlineNodes(item.children));
    else if (block.type === "blockquote") result.push(...inlineNodes(block.children));
    else if (block.type === "paragraph" || block.type === "heading" || block.type === "subtext") visitInline(block.children);
  }
  return result;
}

const sameRange = (a: SourceRange | undefined, b: SourceRange) => a?.start.offset === b.start.offset && a?.end.offset === b.end.offset;
const escapeText = (text: string) => text.replace(/[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/g, "\\$&");

// Compare the parsed tree, preserving all protected leaf payloads. Locations,
// heading summaries and section IDs are derived from source and may move.
function tree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tree);
  if (!value || typeof value !== "object") return value;
  const node = value as Record<string, unknown>;
  const container = "children" in node || "items" in node;
  return Object.fromEntries(Object.entries(node).filter(([key]) =>
    !["range", "labelRange", "urlRange"].includes(key) &&
    !(key === "raw" && (container || node.type === "text")) &&
    !(node.type === "heading" && (key === "id" || key === "text"))
  ).map(([key, child]) => [key, tree(child)]));
}

/** Validate targets against a fresh parse and verify the entire resulting block tree. */
export function applyInlineEdits(source: string, edits: readonly InlineEdit[]): string {
  if (!edits.length) return source;
  applySourceEdits(source, edits.map((edit, index) => {
    if (!edit.range?.start || !edit.range?.end) throw new Error(`Inline edit ${index}: missing source range`);
    const start = edit.range.start.offset, end = edit.range.end.offset;
    return { start, end, original: source.slice(start, end), replacement: "" };
  }));
  const doc = parseGuide(source);
  const nodes = doc.messages.flatMap(message => inlineNodes(message.blocks));
  const replacements: SourceEdit[] = [];
  for (const [index, edit] of edits.entries()) {
    const fail = (reason: string): never => { throw new Error(`Inline edit ${index}: ${reason}`); };
    if (typeof edit.replacement !== "string" || /[\r\n\u0000-\u001F\u007F]/.test(edit.replacement)) fail("replacement must be single-line text without control characters");
    const range = edit.range;
    if (!range?.start || !range?.end) fail("missing source range");
    const start = range.start.offset, end = range.end.offset;
    let replacement = edit.replacement;
    if (edit.kind === "text") {
      const node = nodes.find(n => n.type === "text" && sameRange(n.range, range));
      if (!node || node.type !== "text") fail("unsupported text target");
      const text = node as Extract<InlineNode, { type: "text" }>;
      // A CR removed by the scanner, or a stripped prefix, is not editable text.
      if (/[\r\n]/.test(text.raw) || text.raw.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, "$1") !== text.value)
        fail("non-contiguous or ambiguous text range");
      replacement = replacement === text.value ? text.raw : escapeText(replacement);
      // The scanner consumes one of two leading dots before Markdown parsing.
      // Keep the second dot literal so the immutable first dot stays escaped.
      const lineStart = source.lastIndexOf("\n", start - 1) + 1;
      if (edit.replacement !== text.value && start === lineStart + 1 && source[lineStart] === "." && text.raw.startsWith(".")) {
        if (!edit.replacement.startsWith(".")) fail("dot-escaped text must retain its leading dot");
        replacement = "." + escapeText(edit.replacement.slice(1));
      }
      text.value = edit.replacement;
    } else if (edit.kind === "link-label" || edit.kind === "link-url") {
      const key = edit.kind === "link-label" ? "labelRange" : "urlRange";
      const node = nodes.find(n => n.type === "link" && sameRange(n[key], range)) as LinkNode | undefined;
      if (!node || !node.urlRange) fail("unsupported or ambiguous link target");
      const link = node!;
      if (edit.kind === "link-label") {
        if (link.children.length !== 1 || link.children[0].type !== "text" || !sameRange(link.children[0].range, range)) fail("complex link labels are unsupported");
        const child = link.children[0] as Extract<InlineNode, { type: "text" }>;
        replacement = replacement === child.value ? child.raw : escapeText(replacement);
        child.value = edit.replacement;
      } else {
        if (link.destination.length || !/^https?:\/\//.test(link.url) || /[\s<>"'\\${}]/.test(link.url) || !/^https?:\/\//.test(replacement) || /[\s<>"'\\${}]/.test(replacement)) fail("only literal HTTP/HTTPS destinations are supported");
        try { new URL(replacement); } catch { fail("invalid HTTP/HTTPS URL"); }
        link.url = replacement;
        if (!link.labelRange) {
          const child = link.children[0];
          if (child?.type === "text") child.value = replacement;
        }
      }
    } else fail("unsupported edit kind");
    replacements.push({ start, end, original: source.slice(start, end), replacement });
  }
  const result = applySourceEdits(source, replacements);
  const after = parseGuide(result);
  if (JSON.stringify(tree(doc.messages.map(m => m.blocks))) !== JSON.stringify(tree(after.messages.map(m => m.blocks))))
    throw new Error("Inline edits would change protected syntax or document structure");
  const diagnostics = (d: typeof doc) => JSON.stringify(d.diagnostics.map(({ code, severity, message }) => ({ code, severity, message })));
  if (diagnostics(doc) !== diagnostics(after)) throw new Error("Inline edits would change parser diagnostics");
  return result;
}
