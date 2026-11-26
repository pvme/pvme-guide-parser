# @pvme/guide-parser

Parse PvME guide source into messages, blocks and inline nodes. Includes TypeScript
types and a CLI. Requires ESM; Node.js 22.12+ for Node/CLI use. Rendering, reference
resolution and publishing belong to the consuming app.

## Usage

```sh
npm install @pvme/guide-parser
```

```ts
import { parseGuide } from '@pvme/guide-parser';

const guide = parseGuide('# Equipment\n⬥ **Bring food**\n.tag:equipment');
console.log(guide.messages[0].blocks);
console.log(guide.diagnostics);
```

The result includes the original `source`, `messages`, `sections`, `tags`,
`references`, `commands`, `embeds`, `attachments` and `diagnostics`. Optional YAML
frontmatter appears in `metadata`. Render `messages[].blocks`; the indexes refer
to the same nodes. Narrow nodes by `type`; public types are exported by the package.

`parseGuide(source, { externalTags, validateReferences })` accepts known external
tag names and can disable missing-tag checks with `validateReferences: false`.
Other diagnostics still apply. Inspect each diagnostic's `code`, `severity`,
`message` and `range` to decide whether submission is allowed.

PvME syntax runs before Markdown: column-one `.` separates messages, `..` escapes
one dot, and content after commands starts a new message. Use `message.content`
for command-stripped, dot-unescaped text. For Discord, call
`serializeDiscordMessage(message, { resolveTag })` to resolve tag links, pad empty
text/edge whitespace and enforce the 2000 UTF-16-unit limit. Attachments and
embeds are handled by your app.

## Source ranges and editing

Nodes retain `raw` and `range` in the original source. Offsets are zero-based
UTF-16 code units with exclusive ends; lines and columns are one-based. Ranges
can include syntax or stripped prefixes, so matching `raw` alone does not make
an edit safe.

Links/images optionally expose `labelRange` and `urlRange`, excluding surrounding
Markdown delimiters, destination angle brackets, whitespace and titles. Bare URLs
have no label range. Malformed or ambiguously mapped components omit ranges.
Destinations remain literal, including PvME references.

```ts
import { applyInlineEdits, applySourceEdits } from '@pvme/guide-parser';

// Use a complete text node's range from parseGuide(source).
const updated = applyInlineEdits(source, [
  { kind: 'text', range: textNode.range, replacement: 'Updated text' },
]);

// Literal replacement only; does not validate syntax.
const literal = applySourceEdits('old', [
  { start: 0, end: 3, original: 'old', replacement: 'new' },
]);
```

`applyInlineEdits` supports contiguous text nodes, simple link labels
(`kind: 'link-label'`, `labelRange`) and literal HTTP/HTTPS destinations
(`kind: 'link-url'`, `urlRange`). It escapes text and reparses the batch to reject
unintended syntax, structure or diagnostic changes. Unrelated existing diagnostics
are allowed. Untouched characters and line endings stay identical.

Replacements must be single-line without ASCII controls. Dot-escaped text must
retain its leading dot. URLs require a host and cannot contain whitespace,
angle brackets, quotes, backslashes or dynamic `$`/brace syntax. Unsupported:
embed JSON, code, emojis, mentions, references, commands, attachments, images,
generated content, structural changes, complex labels and partial/ambiguous ranges.

Both APIs use one immutable original source and leave inputs unchanged.
`applySourceEdits` validates integer bounds, expected text, surrogate boundaries
and overlaps; insertions touching another edit's boundary are ambiguous.
Invalid bounds/surrogate splits throw `RangeError`, non-string literal payloads
throw `TypeError`, and other validation failures throw descriptive `Error`s.
No partial result is returned. Reparse after each accepted batch, discard stale
ranges and retain backend conflict checks.

## CLI and development

```sh
npm exec -- pvme-guide-parse guide.txt
```

Omit the filename or use `-` for stdin. The CLI writes JSON; diagnostics do not
change its exit status. I/O and usage failures exit with status 1.

Use Node.js 24 for development (see `.nvmrc`). From the repository root:

```sh
nvm install 24
nvm use 24
npm install
npm test
npm run build
npm run dev
npm run corpus -- ../pvme-guides
npm pack --workspace @pvme/guide-parser
```

Install the generated `.tgz` in a consumer with `npm install /path/to/package.tgz`.
