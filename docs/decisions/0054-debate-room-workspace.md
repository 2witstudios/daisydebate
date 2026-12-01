# 0054: the debater's round room and its document editor

Status: accepted (owner request, 2026-10-05; design
[Debate Room](https://claude.ai/artifact/Y32dLCZuXTwyruTfQFoUFn)). Amended
2026-10-12 (owner-approved redesign, design
[Daisy Room Redesign](https://claude.ai/artifact/TStKrFHBxGakPERdMwwYey),
Proposal page): round bar and one drawer, speaker-primary video, voice-only
bots. Amended 2026-11-02 by [ADR 0097](0097-round-workspace.md), which replaces
the room's layout (§1), the document templates (§3), the resizable video (§5),
the debate marks (§7) and the fair-play rule (§8). Extends
[ADR 0028](0028-tailwind-v4.md) and [ADR 0045](0045-daisy-brand-system.md)
for two narrow styling cases. Amended by [ADR 0113](0113-document-without-page-layout.md), which replaces point 7 with a document without page layout.

Amended by [ADR 0979](0979-the-assistant.md): the AI chat panel has a server, belongs to the Assistant, and proposals name stored lines.

## Context

A debater mid-round needs to see both debaters, the clock, and a place to
write: a flow, cross-examination questions, a plan for the next speech.
The owner rejected a fixed flow grid as too rigid and chose free rich-text
documents, a page tree, chat and an AI helper that can edit the open
document. Daisy builds this itself rather than embedding another product.

## Decision

1. **Layout.** `/rounds/[id]/room` renders outside the shell for a
   debater of a round that has not ended (everyone else, and every ended
   round, gets the receipt at `/rounds/[id]`). One round bar: a drawer
   toggle (the unread chat count when closed), the round kind, the motion,
   the speeches with the live one as the current step, the judge chip
   (`Judge present`, anonymous, or `AI judge`), `Rec` while recording, and
   Leave alone in the far corner behind a confirm. Below it, one closable
   drawer with Files, Chat, AI and Room tabs beside the video, the
   three-column controls row (mic status and both prep clocks; the clock;
   the phase action, Tech issue and the layout menu) and the tabbed
   document. There is no Mute: the server controls the mics. Only the
   video resizes, by one divider; a manual resize pins the layout, and
   Auto picks a preset from the round phase: Speaker while the opponent
   speaks (the speaker large, oneself small, with the next speeches beside
   it), Stage for cross-examination (equal Asking and Answering tiles),
   Focus for prep and one's own speech (small tiles, the document takes the
   height), and Conversation for the judging window (both debaters with the
   human and AI ballot status). The judge never has a tile. A bot opponent
   has no video tile: a persona card with its level, a voice-level meter and
   live captions in an `aria-live` log. On a phone the drawer tabs become
   bottom round tabs (Doc, Files, Chat, AI, Room) and the phase action sits
   above them. After the last speech the room holds the judging window: the
   window's clock, Report a problem, a Ballots section with each ballot's
   status, the judge anonymous and writing in the Room tab, and the
   transcript open first; the deciding ballot completes the round and the
   debaters move to the receipt.
2. **Tiptap 3 (MIT) is the document editor**, in `apps/web` only:
   `@tiptap/react`, `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`
   and `@tiptap/extension-list`, pinned together. No
   Tiptap Pro or cloud packages, plus `@tiptap/html` and `happy-dom` for
   the server-side round trip below.
3. **HTML is the stored source of truth**, as PageSpace stores its pages,
   so an AI reads and edits a document in the form it is stored. Every
   write (editor or agent) is first scanned (`document-scan.ts`): only
   strictly nested markup from the tags the editor writes is accepted
   (no comments, raw-text or foreign elements, no raw `<` or `>` in text
   or attribute values, nothing the HTML parser would re-nest), within a
   depth of 32 and 3,000 elements, so the parser reads exactly what was
   scanned; a seeded differential test checks this against the real
   parser, and that switching off any one depth defence lets a document
   past the bound. It is then parsed through the one document schema
   (`features/documents/document-schema.ts`, shared with prep briefs) on the server and
   serialized back (`normalize-html.ts`), so handlers, style attributes
   and unknown attributes never survive; then it is line-broken by
   only adding newlines (`document-lines.ts`, idempotent), so a line
   number means the same thing to every reader. Agents edit by line range
   or anchor through that one module, with the expected line count and a
   revision compare-and-swap refusing stale edits. Documents live in
   `documents` (owner, title, HTML, revision).
4. **Tiptap's injected stylesheet is off** (`injectCSS: false`): its style
   tag carries no nonce, so the CSP would refuse it. The ProseMirror base
   rules live in `app/theme/room.css` instead.
5. **The tile height is a custom property set through the CSSOM**
   (`element.style.setProperty`), which the CSP allows, read by the room's
   rules in `room.css`; the
   room's fixed metrics are `--spacing-room-*` and `--spacing-round-*`
   theme tokens there. No style attribute and no
   arbitrary class value is introduced.
6. **The document page follows the viewer's theme, and may carry its own
   scheme.** A debater can choose a dark page in a light app or the reverse. `[data-room-page]` joins
   the selector list in `globals.css` that re-declares the tokens, the same
   mechanism ADR 0045 gave the brand sheet's preview panels.
7. **Document layout.** A document is text without page, orientation or column
   settings ([ADR 0113](0113-document-without-page-layout.md)). Text size
   (A−/A+) is the viewer's own and never stored.
8. **Help.** Every Round offers the same help (ADR 0097).

## Consequences

- The room reads `/api/rounds/[roundId]` (`RoundView`, with its runtime
  snapshot) and derives the phase, the lit speech, the clock and both prep
  clocks with `roundPositionAt` once a second in the browser, keeping the
  view current with round sync ([ADR 0066](0066-room-state-sync.md)); an
  ended round leaves for its receipt.
  After the last speech the room enters judging. The mic shows live while
  the debater holds the floor. The Round read and the Room view are
  projected per viewer at the server (DEC-98, DEC-174): a human judge's
  seat is anonymous to everyone but that judge and a seatless host, with no name,
  actor or seat id, and the Round read never carries the host's actor. An
  unreadable stored checkpoint reads as none, so the room shows no live
  position instead of failing. Ratings, stakes, Round commands, chat
  delivery, the AI agents, media and Tech issue have no server yet: their
  controls are shown disabled (DEC-100, DEC-178).
- Account erasure keeps the `users` row, so `ON DELETE CASCADE` does not
  remove a person's documents on erasure; the erasure transaction must
  delete them explicitly.
- Upgrading Tiptap moves all seven packages together and re-checks that no
  extension added later injects a style tag or a style attribute.
