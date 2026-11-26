import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { applyInlineEdits, applySourceEdits, parseGuide } from "@pvme/guide-parser";
import type { InlineEdit, LinkNode, SourceRange, TextNode } from "@pvme/guide-parser";

const walk = (v: any): any[] => !v || typeof v !== "object" ? [] : Array.isArray(v) ? v.flatMap(walk) : [v, ...Object.values(v).flatMap(walk)];
const nodes = (s: string) => walk(parseGuide(s).messages);
const text = (s: string, value: string, occurrence = 0): TextNode => nodes(s).filter(n => n.type === "text" && n.value === value)[occurrence];
const link = (s: string): LinkNode => nodes(s).find(n => n.type === "link");
const slice = (s: string, r: SourceRange | undefined) => r && s.slice(r.start.offset, r.end.offset);
const replaceText = (s: string, value: string, replacement: string) => applyInlineEdits(s, [{ kind: "text", range: text(s, value).range, replacement }]);

describe("literal source edits", () => {
  it("returns unchanged source and handles insertions, deletions and adjacent edits", () => {
    expect(applySourceEdits("abc", [])).toBe("abc");
    expect(applySourceEdits("abc", [{ start: 1, end: 1, original: "", replacement: "X" }])).toBe("aXbc");
    expect(applySourceEdits("abc", [{ start: 0, end: 1, original: "a", replacement: "" }, { start: 1, end: 2, original: "b", replacement: "BB" }])).toBe("BBc");
  });
  it("applies unsorted immutable edits against the original source", () => {
    const edits = Object.freeze([
      Object.freeze({ start: 4, end: 7, original: "cat", replacement: "elephant" }),
      Object.freeze({ start: 0, end: 3, original: "cat", replacement: "x" }),
    ]);
    expect(applySourceEdits("cat cat!", edits)).toBe("x elephant!");
    expect(edits[0].start).toBe(4);
  });
  it.each([[-1, 0], [0, 4], [2, 1], [0.5, 1], [NaN, 1], [0, Infinity]])("rejects invalid offsets %s %s", (start, end) => {
    expect(() => applySourceEdits("abc", [{ start, end, original: "", replacement: "" }])).toThrow("invalid source range");
  });
  it("checks expected source and UTF-16 boundaries", () => {
    expect(() => applySourceEdits("abc", [{ start: 0, end: 1, original: "b", replacement: "" }])).toThrow("does not match");
    for (const [start, end] of [[1, 2], [2, 3], [2, 2]])
      expect(() => applySourceEdits("a🚀b", [{ start, end, original: "a🚀b".slice(start, end), replacement: "x" }])).toThrow("surrogate pair");
    expect(applySourceEdits("a🚀b", [{ start: 1, end: 3, original: "🚀", replacement: "🌍" }])).toBe("a🌍b");
  });
  it.each([[[0, 2], [1, 3]], [[0, 2], [0, 2]], [[1, 1], [1, 1]], [[0, 2], [2, 2]], [[0, 0], [0, 2]]])("rejects overlaps and ambiguous insertions %j", (...ranges) => {
    expect(() => applySourceEdits("abc", ranges.map(([start, end]) => ({ start, end, original: "abc".slice(start, end), replacement: "x" })))).toThrow(/overlap|ambiguous/);
  });
});

describe("source range audit and link components", () => {
  it.each(["# #", "-# -#", "> # #", "⬥ # #", "# a\rb", "-# a\rb"])("maps headings/subtext from token boundaries: %s", s => {
    const n = nodes(s).find(n => n.type === "text");
    expect(n.range.start.offset).toBe(s.lastIndexOf(s.endsWith("#") ? (s.startsWith("-#") ? "-#" : "#") : "a"));
    expect(n.raw).toBe(s.endsWith("#") ? (s.startsWith("-#") ? "-#" : "#") : "a\rb");
  });
  it.each(["\n", "\r\n", "\r\n> "])("does not mistake mapped multiline ranges for editable spans: %j", ending => {
    const s = "> **first" + ending + "second**";
    for (const n of nodes(s).filter(n => n.raw !== undefined && n.range)) expect(slice(s, n.range)).toBe(n.raw);
    const first = text(s, "first");
    expect(applyInlineEdits(s, [{ kind: "text", range: first.range, replacement: "one" }])).toBe(s.replace("first", "one"));
  });
  it.each([
    ['[label](https://x.test/a_(b))', 'label', 'https://x.test/a_(b)'],
    ['[label]( <https://x.test/a_(b)> "title (one)")', 'label', 'https://x.test/a_(b)'],
    ['[a\\]b](https://x.test/a\\(b\\))', 'a\\]b', 'https://x.test/a\\(b\\)'],
    ['[**bold** <:x:123>](https://discord.com/channels/1/2/3)', '**bold** <:x:123>', 'https://discord.com/channels/1/2/3'],
    ['[tag]($linkmsg_intro$)', 'tag', '$linkmsg_intro$'],
    ['[data]($data_link:123:a$)', 'data', '$data_link:123:a$'],
    ['[data]($data_pvme:Sheet!A1$)', 'data', '$data_pvme:Sheet!A1$'],
    ['![alt](<https://x.test/image.png>)', 'alt', 'https://x.test/image.png'],
    ['[https://x.test](https://x.test "https://x.test")', 'https://x.test', 'https://x.test'],
    ['[label](https://x.test "title \\"quoted\\" (one)")', 'label', 'https://x.test'],
  ])("locates independent components: %s", (s, label, url) => {
    const n = nodes(s).find(n => n.type === "link" || n.type === "image");
    expect(slice(s, n.labelRange)).toBe(label);
    expect(slice(s, n.urlRange)).toBe(url);
    expect(slice(s, n.range)).toBe(s);
  });
  it.each(["https://x.test/a_(b).", "<https://x.test/a_(b)>"])("bare links have no editable label: %s", s => {
    expect(link(s).labelRange).toBeUndefined();
    expect(slice(s, link(s).urlRange)).toBe("https://x.test/a_(b)");
  });
  it.each(["[label](<https://x.test/path)", "> [first\n> second](https://x.test)", "[label](https://x.test/a b)"])("withholds ambiguous/recovered components: %s", s => {
    expect(link(s).labelRange).toBeUndefined();
  });
});

describe("syntax-aware edits", () => {
  it("supports no-ops without rewriting escaped text", () => {
    const s = "\\*literal\\*";
    expect(applyInlineEdits(s, [])).toBe(s);
    expect(replaceText(s, "*literal*", "*literal*")).toBe(s);
    expect(replaceText(s, "*literal*", "literal")).toBe("literal");
    expect(replaceText("..a.b", ".a.b", ".a.b")).toBe("..a.b");
    expect(() => replaceText("..old", ".old", "new")).toThrow("leading dot");
  });
  it.each(["**old**", "*old*", "__old__", "***old***", "**outer *old***", "> old", "..old", "⬥ parent\n    • old", "# old", "-# old"])("preserves enclosing syntax: %s", s => {
    expect(replaceText(s, s === "..old" ? ".old" : "old", s === "..old" ? ".new" : "new")).toBe(s.replace("old", "new"));
  });
  it("edits repeated text independently next to emojis", () => {
    const s = "**same** <:magic:123> **same**";
    expect(applyInlineEdits(s, [
      { kind: "text", range: text(s, "same", 1).range, replacement: "longer" },
      { kind: "text", range: text(s, "same").range, replacement: "x" },
    ])).toBe("**x** <:magic:123> **longer**");
  });
  it.each(["\n", "\r\n", "\r\n\n"])("preserves all unrelated source and line endings %j", eol => {
    const s = `---${eol}title: example${eol}---${eol}> old${eol}> next${eol}.${eol}.tag:intro${eol}$linkmsg_missing$${eol}{"title":"unchanged"}${eol}.embed:json`;
    expect(replaceText(s, "old", "new 🚀")).toBe(s.replace("old", "new 🚀"));
  });
  it("edits a label and URL together preserving title, angles and URL parentheses", () => {
    const s = '[old](<https://x.test/a_(b)> "keep (title)")';
    const n = link(s);
    expect(applyInlineEdits(s, [
      { kind: "link-label", range: n.labelRange!, replacement: "new" },
      { kind: "link-url", range: n.urlRange!, replacement: "https://y.test/long_(path)" },
    ])).toBe('[new](<https://y.test/long_(path)> "keep (title)")');
  });
  it.each(["[label](https://x.test/a_(b))", "https://x.test/a_(b)", "<https://x.test/a_(b)>"])("edits destination independently: %s", s => {
    expect(applyInlineEdits(s, [{ kind: "link-url", range: link(s).urlRange!, replacement: "https://y.test/c_(d)" }])).toBe(s.replace("https://x.test/a_(b)", "https://y.test/c_(d)"));
  });
  it("escapes replacement syntax as literal text", () => {
    const replacement = "**bold** <:x:1> @here $linkmsg_x$ [label](https://x.test)";
    const result = replaceText("old", "old", replacement);
    expect(result).toBe("\\*\\*bold\\*\\* \\<\\:x\\:1\\> \\@here \\$linkmsg\\_x\\$ \\[label\\]\\(https\\:\\/\\/x\\.test\\)");
    expect(text(result, replacement).value).toBe(replacement);
  });
  it.each(["new\n.tag:evil", "new\r\n.\nother", "\u0000"])("rejects multiline/control injection %j", replacement => {
    expect(() => replaceText("old", "old", replacement)).toThrow("single-line");
  });
  it.each(["⬥ item", "", "   "])("rejects structural changes %j", replacement => {
    expect(() => replaceText("old", "old", replacement)).toThrow("protected syntax");
  });
  it.each(["javascript:alert(1)", "https://x.test/a b", "https://x.test/$linkmsg_x$", "https://x.test/{{channel:id}}", "https://x.test/)", "https://"])("rejects unsafe URL %s", replacement => {
    const s = "[old](https://x.test)";
    expect(() => applyInlineEdits(s, [{ kind: "link-url", range: link(s).urlRange!, replacement }])).toThrow();
  });
  it.each(["[**label**](https://x.test)", "[label <:x:1>](https://x.test)"])("rejects complex labels %s", s => {
    expect(() => applyInlineEdits(s, [{ kind: "link-label", range: link(s).labelRange!, replacement: "new" }])).toThrow("complex");
    const child = nodes(s).find(n => n.type === "text");
    expect(() => applyInlineEdits(s, [{ kind: "text", range: child.range, replacement: "new" }])).toThrow("unsupported");
  });
  it.each(["`code`", "<:x:1>", "<@123>", "$linkmsg_intro$", ".tag:intro", '{"title":"old"}\n.embed:json', "![alt](https://x.test)"])("rejects unsupported targets %s", s => {
    const n = nodes(s).find(n => n.range && n.type !== undefined && n.type !== "document");
    expect(() => applyInlineEdits(s, [{ kind: "text", range: n.range, replacement: "new" }])).toThrow();
  });
  it("rejects reference destinations, stale ranges and overlaps", () => {
    const s = "[tag]($linkmsg_intro$)";
    expect(() => applyInlineEdits(s, [{ kind: "link-url", range: link(s).urlRange!, replacement: "https://x.test" }])).toThrow("literal");
    const edit: InlineEdit = { kind: "text", range: text("old", "old").range, replacement: "new" };
    expect(() => applyInlineEdits("longer", [edit])).toThrow("unsupported");
    expect(() => applyInlineEdits("old", [edit, edit])).toThrow("overlap");
  });
  it("rejects normalized text containing removed CRs", () => {
    const s = "a\rb";
    expect(() => replaceText(s, "ab", "new")).toThrow("ambiguous");
  });
  it("preserves pre-existing error diagnostics during an unrelated edit", () => {
    const s = 'old\n.\n{"bad":}\n.embed:json\n.\n.future:value';
    expect(replaceText(s, "old", "new")).toBe(s.replace("old", "new"));
  });
  it("keeps Unicode and source coordinates exact in nested formatting", () => {
    const s = '---\r\ntitle: 🚀\r\n---\r\n> **🌍 *old🚀***';
    expect(replaceText(s, "old🚀", "new🌍")).toBe(s.replace("old🚀", "new🌍"));
    const n = text(s, "old🚀");
    expect(n.range.start.line).toBe(4);
    expect(n.range.end.offset - n.range.start.offset).toBe(5);
  });
  it("does not edit text subranges or bare URL labels", () => {
    const s = "old";
    const range = structuredClone(text(s, s).range);
    range.end.offset--;
    expect(() => applyInlineEdits(s, [{ kind: "text", range, replacement: "x" }])).toThrow("unsupported");
    const url = "https://x.test";
    expect(() => applyInlineEdits(url, [{ kind: "text", range: link(url).children[0].range, replacement: "x" }])).toThrow("unsupported");
  });
  it("edits representative real-guide prose while preserving embeds and commands byte-for-byte", () => {
    const s = readFileSync(new URL("./fixtures/afk-arch-glacor.txt", import.meta.url), "utf8");
    const n = nodes(s).find(n => n.type === "text" && /^[A-Za-z][A-Za-z ]{3,}$/.test(n.value));
    expect(n).toBeDefined();
    expect(applyInlineEdits(s, [{ kind: "text", range: n.range, replacement: "Updated prose" }])).toBe(s.slice(0, n.range.start.offset) + "Updated prose" + s.slice(n.range.end.offset));
  });
});
