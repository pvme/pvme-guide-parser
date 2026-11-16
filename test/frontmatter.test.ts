import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseGuide, serializeDiscordMessage } from "@pvme/guide-parser";

describe("YAML frontmatter", () => {
  it.each([
    ["styles: [magic", "The metadata is missing a closing ]. Add it at the end of the value."],
    ['title: "unfinished', 'The metadata is missing a closing ". Add it at the end of the value.'],
    ["title: a\ntitle: b", "A metadata field is repeated. Give each field a unique name."],
    ["title: hello\n\tother: world", "Use spaces instead of tabs to indent metadata fields."],
    ["value: *missing", "A YAML reference (*name) has no matching &name defined earlier. Define it first, or replace the reference with its value."],
    ["value: !unknown hello", "A YAML type label in the metadata is not supported. Remove the !label and use a plain value."],
  ])("explains how to fix invalid metadata: %j", (yaml, message) => {
    const doc = parseGuide(`---\n${yaml}\n---\nBody`);
    expect(doc.diagnostics).toMatchObject([{ code: "INVALID_FRONTMATTER", severity: "error", message }]);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["Body"]);
  });

  it("explains how to close the metadata block", () => {
    expect(parseGuide("---\ntitle: hello").diagnostics[0].message)
      .toBe("The metadata block isn't closed. Add --- on its own line before the guide content.");
  });

  it.each(["\n", "\r\n"])("ignores blank lines after frontmatter and preserves positions with %j", newline => {
    const heading = "# Ghrazi Blood Knights Solo 100% Ranged-Melee Hybrid <:ranged:580168050121113623>";
    const source = ["---", "hello: hello", "---", "", " \t ", heading, "", "Body"].join(newline);
    const doc = parseGuide(source);
    expect(doc.metadata).toEqual({ hello: "hello" });
    expect(doc.source).toBe(source);
    expect(doc.messages).toHaveLength(1);
    expect(doc.messages[0].content).toBe(`${heading}\n\nBody`);
    expect(doc.messages[0].raw).toBe([heading, "", "Body"].join(newline));
    expect(serializeDiscordMessage(doc.messages[0])).toBe(`${heading}\n\nBody`);
    expect(doc.messages[0].range.start).toEqual({ line: 6, column: 1, offset: source.indexOf(heading) });
    expect(doc.sections[0].range.start).toEqual(doc.messages[0].range.start);
    expect(doc.messages[0].blocks[0].type).toBe("heading");
    expect(doc.diagnostics).toEqual([]);
  });

  it("ignores a single blank line after frontmatter", () => {
    const doc = parseGuide("---\nhello: hello\n---\n\n# Guide");
    expect(serializeDiscordMessage(doc.messages[0])).toBe("# Guide");
    expect(doc.messages[0].range.start.line).toBe(5);
  });

  it("keeps leading blank lines when there is no frontmatter", () => {
    const doc = parseGuide("\n# Guide");
    expect(doc.messages[0].content).toBe("\n# Guide");
    expect(doc.messages[0].range.start.offset).toBe(0);
  });

  it("does not create a message for frontmatter followed only by blank lines", () => {
    const doc = parseGuide("---\nhello: hello\n---\n\n \t\n");
    expect(doc.metadata).toEqual({ hello: "hello" });
    expect(doc.messages).toEqual([]);
    expect(doc.diagnostics).toEqual([]);
  });

  it("also skips blank lines after malformed frontmatter", () => {
    const doc = parseGuide("---\nhello: [\n---\n\n# Guide");
    expect(doc.diagnostics[0].code).toBe("INVALID_FRONTMATTER");
    expect(serializeDiscordMessage(doc.messages[0])).toBe("# Guide");
    expect(doc.messages[0].range.start.line).toBe(5);
  });

  it.each(["title:something", "title: something"])("accepts optional spacing after a metadata key: %s", yaml => {
    const source = `---\n${yaml}\n---\n# Guide`;
    const doc = parseGuide(source);
    expect(doc.metadata).toEqual({ title: "something" });
    expect(doc.source).toBe(source);
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["# Guide"]);
    expect(doc.diagnostics).toEqual([]);
  });

  it("accepts mixed key spacing and keeps YAML value types", () => {
    const doc = parseGuide('---\ntitle:something\nboss: solak\nstyles:[magic, melee]\npublished:true\ncount:2\nextra:null\n---\nBody');
    expect(doc.metadata).toEqual({ title: "something", boss: "solak", styles: ["magic", "melee"], published: true, count: 2, extra: null });
    expect(doc.diagnostics).toEqual([]);
  });

  it("preserves colons in values and indented YAML text", () => {
    const doc = parseGuide('---\nurl:https://example.test/a:b\nlabel:hello:world\nquoted:"title:something"\nnotes: |\n  title:something\nfolded: >\n  title:something\nnested:\n  label: "title:something"\n---\nBody');
    expect(doc.metadata).toEqual({
      url: "https://example.test/a:b", label: "hello:world", quoted: "title:something",
      notes: "title:something\n", folded: "title:something\n", nested: { label: "title:something" },
    });
    expect(doc.diagnostics).toEqual([]);
  });

  it.each(["\n", "\r\n"])("preserves body and YAML diagnostic offsets after normalizing key spacing with %j", newline => {
    const source = ["---", "title:something", "bad:[a,,b]", "---", "# Guide"].join(newline);
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.source).toBe(source);
    expect(doc.diagnostics).toMatchObject([{
      code: "INVALID_FRONTMATTER", severity: "error",
      range: { start: { line: 3, column: 8, offset: source.indexOf(",,") + 1 }, end: { offset: source.indexOf(",,") + 2 } },
    }]);
    expect(doc.messages[0].range.start).toEqual({ line: 5, column: 1, offset: source.indexOf("# Guide") });
    expect(serializeDiscordMessage(doc.messages[0])).toBe("# Guide");
  });

  it("exposes YAML values without enforcing metadata fields", () => {
    const doc = parseGuide([
      "---", "kind: boss-rotation", "boss: solak", "styles: [magic, melee]",
      "label: Solo Magic–Melee Hybrid", "published: true", "version: 2", "speed: 1.5",
      "extra: {nested: null}", "---", "# Solak - Magic-Melee Hybrid Solo",
    ].join("\n"));
    expect(doc.metadata).toEqual({
      kind: "boss-rotation", boss: "solak", styles: ["magic", "melee"],
      label: "Solo Magic–Melee Hybrid", published: true, version: 2, speed: 1.5,
      extra: { nested: null },
    });
    expect(doc.diagnostics).toEqual([]);
    expect(doc.sections.map(s => s.heading)).toEqual(["Solak - Magic-Melee Hybrid Solo"]);
  });

  it.each([
    "", "# only a comment", "plain string", "false", "42", "null", "[magic, melee]",
    "- magic\n- melee", "hello-few':hello3£", '"title:something"',
    '"first\ntitle:something"', "https://example.test/a:b",
  ])("rejects frontmatter without an object of fields: %j", yaml => {
    const source = `---\n${yaml}\n---\nBody`;
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.diagnostics).toMatchObject([{
      code: "INVALID_FRONTMATTER", severity: "error", message: "Write metadata as named fields, for example 'title: My guide'. Use {} if you don't need any fields.",
      range: { start: { line: 2, column: 1, offset: 4 }, end: { offset: source.lastIndexOf("---") } },
    }]);
    expect(doc.source).toBe(source);
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["Body"]);
  });

  it("accepts an empty object and objects in flow syntax", () => {
    expect(parseGuide("---\n{}\n---\nBody").metadata).toEqual({});
    expect(parseGuide("---\n{title: something, styles: [magic, melee]}\n---\nBody").metadata)
      .toEqual({ title: "something", styles: ["magic", "melee"] });
  });

  it("leaves existing guides unchanged with metadata absent", () => {
    const source = readFileSync(new URL("./fixtures/biting.txt", import.meta.url), "utf8");
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.source).toBe(source);
    expect(doc.messages[0].range.start.offset).toBe(0);
    expect(doc.embeds[0].value).toMatchObject({ embed: { title: expect.stringContaining("Biting") } });
  });

  it.each(["\n---\nkey: value\n---", " ---\nkey: value\n---", "--- \nkey: value\n---", "---suffix\nkey: value\n---"])("requires an exact delimiter at the beginning: %j", source => {
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.messages[0].content).toBe(source);
    expect(doc.diagnostics).toEqual([]);
  });

  it("excludes all frontmatter syntax from guide parsing and Discord serialization", () => {
    const body = "# Guide\n.tag:guide\n.\nSee $linkmsg_guide$.";
    const doc = parseGuide(`---\nnotes: |\n  # Hidden heading\n  .tag:hidden\n  .\n  $linkmsg_missing$\n---\n${body}`);
    expect(doc.sections.map(s => s.heading)).toEqual(["Guide"]);
    expect(doc.commands.map(c => c.parameter)).toEqual(["guide"]);
    expect(Object.keys(doc.tags)).toEqual(["guide"]);
    expect(doc.separators).toHaveLength(1);
    expect(doc.references.map(r => r.target)).toEqual(["guide"]);
    expect(doc.diagnostics).toEqual([]);
    expect(doc.messages.map(m => serializeDiscordMessage(m, { resolveTag: () => "url" })))
      .toEqual(["# Guide", "See url."]);
    expect(doc.messages.every(m => !m.raw.includes("Hidden"))).toBe(true);
  });

  it.each(["\n", "\r\n"])("retains original source positions with %j newlines", newline => {
    const prefix = ["---", "label: 🚀", "---", ""].join(newline);
    const body = ["# Guide", "> **bold**", ".tag:guide", ".", "$linkmsg_missing$"].join(newline);
    const source = prefix + body;
    const doc = parseGuide(source);
    expect(doc.source).toBe(source);
    expect(doc.range.start.offset).toBe(0);
    expect(doc.range.end.offset).toBe(source.length);
    expect(doc.messages[0].range.start).toEqual({ line: 4, column: 1, offset: prefix.length });
    expect(doc.messages[0].raw).toBe(source.slice(prefix.length, source.indexOf(`.${newline}`)));
    expect(doc.sections[0].range.start).toEqual(doc.messages[0].range.start);
    expect(doc.commands[0].range.start).toEqual({ line: 6, column: 1, offset: source.indexOf(".tag:") });
    expect(doc.references[0].range.start).toEqual({ line: 8, column: 1, offset: source.indexOf("$linkmsg_") });
    expect(doc.diagnostics[0]).toMatchObject({ code: "MISSING_TAG", range: doc.references[0].range });
    const quote = doc.messages[0].blocks[1];
    expect(quote.type).toBe("blockquote");
    if (quote.type !== "blockquote") throw new Error("Expected quote");
    const paragraph = quote.children[0];
    if (paragraph.type !== "paragraph") throw new Error("Expected paragraph");
    expect(paragraph.children[0]).toMatchObject({
      raw: "**bold**", range: { start: { line: 5, column: 3, offset: source.indexOf("**bold**") } },
    });
  });

  it.each(["\n", "\r\n"])("diagnoses malformed YAML and still parses the body with %j", newline => {
    const source = ["---", "styles: [magic", "---", "# Visible"].join(newline);
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.diagnostics).toHaveLength(1);
    expect(doc.diagnostics[0]).toMatchObject({ code: "INVALID_FRONTMATTER", severity: "error", range: { start: { line: 3, column: 1, offset: source.indexOf("---", 3) } } });
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["# Visible"]);
    expect(doc.source).toBe(source);
  });

  it.each(["---", "---\nlabel: private\n# Hidden\n.tag:hidden", "---\r\nlabel: private\r\n--- \r\n# Hidden"])("diagnoses unclosed frontmatter and withholds it from publishing: %j", source => {
    const doc = parseGuide(source);
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.diagnostics).toMatchObject([{ code: "UNCLOSED_FRONTMATTER", severity: "error", range: { start: { offset: 0 }, end: { offset: source.length } } }]);
    expect(doc.messages).toEqual([]);
    expect(doc.sections).toEqual([]);
    expect(doc.commands).toEqual([]);
    expect(doc.source).toBe(source);
  });

  it.each(["---\n{}\n---", "---\r\n{}\r\n---\r\n"])("handles frontmatter without a body: %j", source => {
    const doc = parseGuide(source);
    expect(doc.metadata).toEqual({});
    expect(doc.messages).toEqual([]);
    expect(doc.diagnostics).toEqual([]);
  });

  it("reports YAML alias conversion errors without throwing or publishing metadata", () => {
    const doc = parseGuide("---\nvalue: *missing\n---\nBody");
    expect(doc).not.toHaveProperty("metadata");
    expect(doc.diagnostics).toMatchObject([{ code: "INVALID_FRONTMATTER", severity: "error" }]);
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["Body"]);
  });

  it("excludes metadata headings, commands and references from Discord and guide structure", () => {
    const doc = parseGuide('---\n# Secret heading\n.tag: private\n.pin: keep\nlabel: "$linkmsg_private$"\n---\n# Visible\n.tag:visible\n.\nBody');
    expect(doc.sections.map(s => s.heading)).toEqual(["Visible"]);
    expect(doc.commands.map(c => c.parameter)).toEqual(["visible"]);
    expect(Object.keys(doc.tags)).toEqual(["visible"]);
    expect(doc.references).toEqual([]);
    expect(doc.separators).toHaveLength(1);
    expect(doc.messages.map(m => serializeDiscordMessage(m))).toEqual(["# Visible", "Body"]);
    expect(doc.messages.every(m => m.pin === null)).toBe(true);
    expect(doc.diagnostics).toEqual([]);
  });
});
