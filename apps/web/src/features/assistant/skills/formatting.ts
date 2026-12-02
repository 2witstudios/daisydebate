import type { Skill } from './skill';

export const formattingSkill: Skill = {
  name: 'Formatting',
  needs: ['read', 'replace_lines', 'insert_lines'],
  body: `Documents hold a small set of blocks, and anything else is removed when the document is stored:

- Headings: <h1> for the document's title, <h2> for a contention or section, <h3> for a subpoint.
- Paragraphs: <p>…</p>.
- Lists: <ul> or <ol> whose items are <li><p>…</p></li>. A list item always holds a paragraph.
- Quotations: <blockquote><p>…</p></blockquote>.
- A rule between sections: <hr>.
- Inside a block: <strong> for the words to stress when reading aloud, <em> for a title or a citation, <s>, and <br>.

There are no links, tables, images, colours or font sizes. Write an address out as text.

A document someone must read from under time pressure should be easy to scan: one idea per paragraph, a tag line in <strong> at the start of each argument, short lists rather than long sentences of alternatives. Use the same heading level for the same kind of thing throughout.

When you are asked to format a document, change its structure and leave its words alone unless the member asks for editing too. Read it, then replace whole blocks.`,
};
