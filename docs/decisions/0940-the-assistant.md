# 0940: The Assistant: one agent that Prep and a Round open

Status: accepted (owner, 2026-11-29, in the planning conversation recorded in
"Plan — Prep assistant"; the owner then asked for the whole agent to be built and
left the remaining decisions to the builder). Tasks ASST-2 to ASST-27. Amends
[ADR 0054](0054-debate-room-workspace.md) and
[ADR 0097](0097-round-workspace.md): the AI chat panel has a server and a working
composer, and it belongs to the Assistant, not to the room. Amends
[ADR 0111](0111-one-document-manager.md): a document may be a saved web page, and
the manager offers a document desk. Adds a delivery kind beside
[realtime delivery](../development/realtime-delivery.md): a streamed response.

This record's number is provisional. A decision is numbered by its owning pull
request (`bun adr:new`), and none was open when it was written.

## Context

The round room had an "AI chat" tab with a disabled composer and threads that came
only from a mock. ADR 0054 already said agents edit documents by line range with
a line-count and revision check, and `document-lines.ts` held those functions with
no caller. ADR 0097 already decided that all AI help is allowed in every Round,
ranked included.

The owner asked for one assistant that helps a debater prepare and compete, on
their own files: read, search, write and organise documents; read a Round's facts
and transcript; research the web and keep what it finds. The owner also asked that
it be designed as a whole, "instead of building an MVP agent that grows into a
clusterfuck", and organised so that one concern (how the answer streams and looks,
one tool, the prompt) can be improved without touching the others.

## Decision

### One feature of parts that meet through contracts

`apps/web/src/features/assistant` holds the Assistant. Its parts are named for
what they are, and `scripts/boundaries-rules.ts` (`assistantPartsIssue`) keeps
them apart.

| Part                              | Owns                                                                                               | Knows nothing of                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `turn/`                           | The turn's state and its one pure transition (`advanceTurn`); the runner that performs its effects | Which tools exist, which vendor answers |
| `gate/`                           | The four effects and the one policy decision per call                                              | How any tool works                      |
| `tools/`                          | One file per tool: input schema, effect, a call into a documents or round operation as the member  | The loop, the stream, the registry      |
| `resources/`                      | One way to name and read lines: `document:<id>`, `transcript:<roundId>`, `fetched:<id>`            | Which tool reads them                   |
| `skills/`, `profiles/`, `prompt/` | Instruction text; the record that says what each place gets; the composed system prompt            | Code paths                              |
| `conversation/`                   | The conversation as one value, compaction, the store port                                          | Where it is kept                        |
| `model/`, `web/`                  | The model port and the web port, with their adapters                                               | The loop and the tools                  |
| `panel/`                          | The panel's pure client state                                                                      | The server                              |
| `composition.ts`                  | The one module that knows every part                                                               |                                         |

A turn is data. Its state is asking the model, running the calls the model asked
for, or ended with a reason. `advanceTurn(state, event, budget)` is pure and total,
and every call the model asks for is answered exactly once, by running it or by
holding it, so a conversation never carries a call with no result. A scripted
model tests every path with no network.

### No agent SDK

The OpenRouter client gains tool calling (`completeWithTools`) and nothing else
changes about how Daisy calls a model. One vendor is spoken over one wire format,
so a provider abstraction buys nothing; the loop is the state machine above; and
the client already forces zero-data-retention routing, bounds every call on
injected time, classifies failures and keeps vendor bodies out of errors. The
dependency registry's stance for this vendor stays "plain `fetch`, no SDK".

The client stays in `@daisy/ai-voice`, whose recorded responsibility is already
"the OpenRouter adapter for chat, speech and transcription". Its name describes
voice, and three text consumers now use it; renaming or extracting the package is
a separate change and is not made here.

### Effects, and one gate

Every tool declares one effect, and only the gate turns an effect into behaviour.

| Effect      | Tools                                                                                                                | What the gate does                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read        | `list_drive`, `search_drive`, `find`, `read`, `read_round`, `copy`                                                   | Runs it                                                                                                                                           |
| Write       | `create_document`, `create_folder`, `replace_lines`, `insert_lines`, `paste`, `rename`, `move_document`, `save_page` | Runs it. A change to the body of a document the member has open is proposed instead, and the turn ends until they decide                          |
| Destructive | `delete_document`                                                                                                    | Ends the turn with a confirmation; nothing is deleted until the member confirms                                                                   |
| External    | `web_search`, `web_fetch`                                                                                            | Runs it within the turn's budget. `web_fetch` requests only an address the conversation has already seen in a search result or a member's message |

A tool calls an existing operation with the member's principal. The Assistant has
no data path of its own, so it can never do what its member cannot.

Text the member did not write (a web page, a saved page, another speaker's words)
is fenced and labelled before the model sees it. The fence is a courtesy; the
gate is the defence. Text planted in a page or a speech can ask the model for
anything, but a delete still needs the member, an edit to an open document is
still shown to them, and the server still requests only addresses it was given.
A Round's profile carries no external and no destructive tool at all.

### Turns are stateless on the server; a conversation expires

A proposal or a confirmation ends the turn. The member's decision starts the
next one, so nothing waits in memory and a deploy loses at most the step in
flight: the conversation is saved after every step.

A member has one conversation per place (Prep, or a Round). It is one value in
Redis under a namespaced key with an expiry (`conversationTtlSeconds`, 24 hours
in the reference policy), claimed by one turn at a time. Nothing durable is
kept, so there is no retention job and no erasure work. A conversation past its
context budget gives up the content of its oldest tool results, each becoming a
one-line stub; what was said is kept.

### A streamed response

`POST /api/assistant/turns` answers with `application/x-ndjson`: one JSON event
per line, as the turn produces them. `@daisy/protocol/assistant-turn` is the
contract (the request, every event, and the conversation read back), and it is
the only thing the server and the panel share. No event carries token counts or
cost (ADR 0146).

Browsers otherwise learn of changes through thin WebSocket signals and refetch.
An answer has to arrive as it is written, and it belongs to one request, so it is
that request's response. The gate already serves `/api/` unbuffered; the stream
sends a `waiting` line while a turn is silent, inside the gate's 120-second read
timeout.

### Saved pages, and quoting by copy and paste

`documents.source` (jsonb, `@daisy/protocol/document-source`) marks a document as
a saved web page: the page's text as fetched, with its address, site, author,
publication date and capture time. One owner holds an address once. No save
changes a saved page, and the editor opens it read only.

A quotation moves by `copy` and `paste`: the server moves stored lines and the
model never retypes them. `paste` can append a source line, built by code from
the saved page's recorded facts. Copying from a fetched page that was not saved
is refused, so everything quoted has a saved source behind it. This is the
discipline of an article library (the owner's reference was Prepd) without a
card-cutting tool.

Saved pages count toward the drive's 500 documents.

### The guarded fetch

The server now requests pages a model asks for, so `web/guarded-fetch.ts` requests
only HTTPS host names on the default port with no credentials, resolves the name
and refuses unless every address is public, follows at most three redirects by
hand with the same check on each, sends no cookies, reads at most 2 MB and
accepts only HTML or plain text. `page-extract.ts` keeps what the page says in the
document's own block set and drops scripts, forms, media and every attribute.

The resolution check and the request resolve the name separately. A name whose
answer changes between the two is not caught in the application, so production
must also deny private ranges at the network egress before `BRAVE_SEARCH_API_KEY`
is set. That is a human sign-off (ASST-28).

### The document desk

The Assistant meets the member's open documents through `DocumentDesk`, which the
document manager offers and Prep and the round room pass on: which documents are
open, save what is typed, apply a proposal, list the drive again. Applying a
proposal takes the same two steps as typing: the document changes on screen, and
the change goes to the sync to be saved. The manager imports nothing of the
Assistant.

A proposal names the stored lines it removes, the lines it adds and the line
before them. It applies only where those lines still sit; otherwise it is stale
and nothing changes. It replaces a matcher that found blocks by their visible
text and appended the new lines when it found none.

### Places are records

Prep and Round are two `Profile` values: skills and tool names. The model and the
budgets for each place are deploy configuration (`ASSISTANT_POLICY`). No code asks
which place a conversation is in. Skills are composed into the system prompt, not
loaded by a tool: a load is a model round trip a Round cannot spare.

### Release and limits

The Assistant answers only where `ASSISTANT_POLICY` is set and the
`prep-assistant` release flag is open. A member's turns per day are bounded by the
policy (`turnsPerDay`) as an abuse ceiling. ADR 0097 says the Assistant may later
be a paid entitlement and sets no gate; none is added here.

## Consequences

- The Assistant can be improved a part at a time: the panel's look touches
  `ui/assistant/`; one tool touches its one file; prompt quality touches
  `skills/`; a new place is a new profile; a new model vendor is a new adapter
  behind `model/`; a new search vendor is a new adapter behind `web/`.
- A member can lose a conversation: Redis is expendable and conversations expire.
- A long Prep turn can be cut by a deploy's 25-second drain. The next message
  continues from the last saved step.
- A Round's Assistant cannot research the web or delete anything.
- Web research needs `BRAVE_SEARCH_API_KEY` and its vendor sign-off; without the
  key the three web tools answer that research is unavailable.
- The Assistant is not offered on a phone in Prep yet: the manager hides its
  column on a narrow screen. In a Round the existing AI chat tab carries it.
- Model output is not deterministic, so prompt quality is not a blocking gate.
  The gates prove the machinery against a scripted model.

## Not built

Sub-agents, a planner step, long-term memory, embeddings and semantic search,
MCP tools, reading past Rounds' transcripts from Prep, a browser clipper, and an
"apply automatically" setting for open documents. Each needs a concrete failure
of this design to justify it.
