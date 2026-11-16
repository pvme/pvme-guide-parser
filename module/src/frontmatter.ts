import { isMap, parseDocument, Parser, type CST, type YAMLError } from "yaml";
import type { GuideDocument } from "./types.js";
import type { Source } from "./source.js";

function frontmatterIssue(issue: YAMLError): string {
  const closing = issue.message.match(/(?:end with a |Missing closing )([\]}'"])/)?.[1];
  if (closing) return `The metadata is missing a closing ${closing}. Add it at the end of the value.`;
  switch (issue.code) {
    case "DUPLICATE_KEY":
      return "A metadata field is repeated. Give each field a unique name.";
    case "TAB_AS_INDENT":
      return "Use spaces instead of tabs to indent metadata fields.";
    case "BAD_INDENT":
    case "BLOCK_AS_IMPLICIT_KEY":
    case "MULTILINE_IMPLICIT_KEY":
      return "Check the metadata indentation. Put each field on its own line and align fields at the same level.";
    case "MISSING_CHAR":
      return "The metadata is missing a comma or colon. Write fields as 'name: value' and separate list items with commas.";
    case "BAD_DQ_ESCAPE":
      return "A backslash in a quoted metadata value is invalid. Use single quotes around literal text such as file paths.";
    case "TAG_RESOLVE_FAILED":
    case "MULTIPLE_TAGS":
      return "A YAML type label in the metadata is not supported. Remove the !label and use a plain value.";
    case "BAD_ALIAS":
    case "ALIAS_PROPS":
    case "MULTIPLE_ANCHORS":
      return "A YAML reference in the metadata is invalid. Check its &name and *name, or replace it with the value directly.";
    case "RESOURCE_EXHAUSTION":
      return "The metadata is too complex to read. Simplify nested values and repeated YAML references.";
    default:
      return "Couldn't read this part of the metadata. Check the 'name: value' fields, indentation, quotes and brackets.";
  }
}

/** Tolerate missing spaces in simple, unquoted top-level metadata keys only. */
function normalizeKeySpacing(text: string) {
  const insertions: number[] = [];
  function inspect(token: CST.Token | null | undefined) {
    if (token?.type !== "scalar") return;
    for (const match of token.source.matchAll(/^([A-Za-z_][\w.-]*:)(?=[^\s/])/gm)) {
      const offset = token.offset + match.index;
      if (offset === 0 || /[\r\n]/.test(text[offset - 1])) insertions.push(offset + match[1].length);
    }
  }
  // Let YAML identify keys and scalars so quoted text, block literals, flow
  // collections and existing mapping values are never rewritten.
  for (const token of new Parser().parse(text)) {
    if (token.type !== "document") continue;
    if (token.value?.type === "block-map") {
      for (const item of token.value.items) inspect(item.key);
    } else inspect(token.value);
  }
  insertions.sort((a, b) => a - b);
  let normalized = "", previous = 0;
  for (const offset of insertions) {
    normalized += text.slice(previous, offset) + " ";
    previous = offset;
  }
  normalized += text.slice(previous);
  return {
    text: normalized,
    originalOffset(offset: number) {
      const added = insertions.filter((position, index) => position + index < offset).length;
      return Math.min(text.length, Math.max(0, offset - added));
    },
  };
}

/** Keep the original Source intact so all body offsets remain absolute. */
export function readFrontmatter(source: Source, doc: GuideDocument): number {
  if (source.lines[0].text !== "---") return 0;
  const closing = source.lines.findIndex((line, index) => index > 0 && line.text === "---");
  if (closing < 0) {
    source.report("UNCLOSED_FRONTMATTER", "The metadata block isn't closed. Add --- on its own line before the guide content.", 0, source.text.length, "error");
    return source.text.length;
  }

  const start = source.lines[1].start;
  const end = source.lines[closing].start;
  let bodyLine = closing + 1;
  while (bodyLine < source.lines.length && !source.lines[bodyLine].text.trim()) bodyLine++;
  const bodyStart = source.lines[bodyLine]?.start ?? source.text.length;
  try {
    const normalized = normalizeKeySpacing(source.text.slice(start, end));
    const yaml = parseDocument(normalized.text, { prettyErrors: false });
    for (const issue of [...yaml.errors, ...yaml.warnings]) {
      source.report("INVALID_FRONTMATTER", frontmatterIssue(issue), start + normalized.originalOffset(issue.pos[0]), start + normalized.originalOffset(issue.pos[1]), "error");
    }
    if (!yaml.errors.length && !yaml.warnings.length) {
      if (isMap(yaml.contents)) doc.metadata = yaml.toJS();
      else source.report("INVALID_FRONTMATTER", "Write metadata as named fields, for example 'title: My guide'. Use {} if you don't need any fields.", start, end, "error");
    }
  } catch (error) {
    // Conversion can also fail, e.g. when YAML aliases exceed the library limit.
    const message = error instanceof Error && error.message.startsWith("Unresolved alias")
      ? "A YAML reference (*name) has no matching &name defined earlier. Define it first, or replace the reference with its value."
      : "Couldn't read the metadata. Simplify nested values and replace YAML references with their values.";
    source.report("INVALID_FRONTMATTER", message, start, end, "error");
  }
  return bodyStart;
}
