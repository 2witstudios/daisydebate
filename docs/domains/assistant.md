# The Assistant

The Assistant is the member's own helper in Prep and in a Round: it reads,
searches, writes and organises the documents in their drive, reads the Round they
are in, and researches the web. [ADR 0979](../decisions/0979-the-assistant.md) is
the decision; this page is the map for working on it.

## Words

| Word           | Meaning                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------- |
| Assistant      | The member-facing helper. Never the bots, the AI judge or Round analysis                        |
| Place          | Where a conversation is opened: Prep, or one Round                                              |
| Conversation   | One member's thread in one place. One value in Redis, expiring                                  |
| Turn           | One member input and everything the Assistant does before it stops                              |
| Step           | One model call in a turn, with the tool calls it asks for                                       |
| Tool           | A named action the model may ask for. One file; wraps one operation as the member               |
| Effect         | What a tool does to the world: read, write, destructive or external                             |
| Resource       | Anything read as numbered lines: a document, a saved page, a fetched page, a Round's transcript |
| Saved page     | A web page kept in the drive as a document with a source. Read and copied from, never edited    |
| Clipboard      | Stored lines copied from a resource, pasted without the model retyping them                     |
| Proposal       | A change to an open document that the member applies or discards                                |
| Pending action | A proposal or a confirmation that ended a turn and waits for the member                         |
| Skill          | Instruction text for one kind of work, with the tools it relies on                              |
| Profile        | The record that says which skills and tools a place gets                                        |

## How a turn runs

1. The panel posts the place and an input to `POST /api/assistant/turns`: a
   message, the member's decisions on pending actions, or a reset.
2. The route passes the member boundary (origin, principal, authorization, rate
   limit), then the feature's gates: `ASSISTANT_POLICY` is set, the
   `prep-assistant` flag is open, and in a Round the member may read it.
3. One turn claims the conversation; a second is refused as busy.
4. `beginTurn` settles every pending action and takes the input in.
5. `runTurn` does what `advanceTurn` says: ask the model, run a call, hold a call,
   end. Each call goes through `gate` first.
6. Events stream to the panel as JSON lines. The conversation is saved after
   every step.

## Working on one part

Each row is one concern, the files it owns, and the test that proves it alone.

| To change                                   | Touch                                                                                                   | Proof                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| How the answer streams and looks            | `ui/assistant/`                                                                                         | `assistant-driver.test.ts` over recorded lines; the browser test                  |
| What the panel shows for an event           | `features/assistant/panel/panel-state.ts`                                                               | `panel-state.test.ts`                                                             |
| What the stream carries                     | `packages/protocol/src/assistant-turn.ts`                                                               | `assistant-turn.test.ts`; both sides stop compiling                               |
| The loop, budgets, stops                    | `features/assistant/turn/`                                                                              | `advance-turn.test.ts`, `run-turn.test.ts` over a scripted model                  |
| What is run, proposed, confirmed or refused | `features/assistant/gate/gate.ts`                                                                       | `gate.test.ts`, one table                                                         |
| One tool                                    | Its file under `features/assistant/tools/`                                                              | `tools.test.ts` against the real document operations in memory                    |
| A new kind of thing to read                 | `features/assistant/resources/read-resource.ts`                                                         | `tools.test.ts`                                                                   |
| What the Assistant is told                  | `features/assistant/skills/`, `prompt/system-prompt.ts`                                                 | `profile.test.ts`; a live run by hand                                             |
| What a place gets                           | `features/assistant/profiles/profile.ts`, `ASSISTANT_POLICY`                                            | `profile.test.ts`, `assistant-policy.test.ts`                                     |
| The model vendor or wire                    | `packages/ai-voice/src/openrouter.ts`, `features/assistant/model/`                                      | `openrouter-tools.test.ts`                                                        |
| The search vendor                           | `features/assistant/web/search-brave.ts`                                                                | `search-brave.test.ts`                                                            |
| Fetch safety                                | `features/assistant/web/guarded-fetch.ts`, `public-address.ts`                                          | `guarded-fetch.test.ts`                                                           |
| Turning a page into a document              | `features/assistant/web/page-extract.ts`                                                                | `page-extract.test.ts`                                                            |
| Where conversations are kept                | `features/assistant/conversation/conversation-store.ts`, `packages/redis/src/assistant-conversation.ts` | `conversation-store.test.ts`, `assistant-conversation.test.ts`                    |
| Line edits, proposals, saved pages          | `features/documents/`                                                                                   | `document-lines.test.ts`, `document-proposal.test.ts`, `documents.integration.ts` |
| The whole path                              | Nothing                                                                                                 | `integration/assistant-turn.integration.ts`, `e2e/assistant.e2e.ts`               |

## Adding a tool

1. Write one file under `tools/<family>/` exporting one `Tool`: name,
   description, a strict Zod input with a description on every field, one effect,
   a one-line `summary`, and `run`. Call an existing operation through
   `context.ports` with `context.principal`.
2. Return a refusal for anything the model can correct (`refused(reason, text)`),
   and throw only for a failure it cannot.
3. A write to a document's body also gives `edits` (its target and the same
   change as a proposal). A destructive tool gives `confirm`. An external tool
   that requests an address gives `url`.
4. Add it to `tools/registry.ts` and to the profiles that should have it.
5. Fence anything the member did not write with `untrusted`.

## Limits that are deliberate

- A read returns at most 400 lines or 24,000 characters; a find returns 50
  matches; the clipboard holds 8 clips; 3 fetched pages are held unsaved.
- `find` is literal text. A model-written pattern is never compiled.
- A Round has no web tools and no delete.
- Folders are never deleted by a tool.

## Configuration

`ASSISTANT_POLICY` (JSON) names, for `prep` and `round`: `model`, `reasoning`,
`maxSteps`, `maxCallsPerStep`, `externalCalls`, `deadlineMs`, `maxOutputTokens`
and `contextChars`; and `conversationTtlSeconds` and `turnsPerDay`. A reference
value:

```json
{
  "prep": {
    "model": "anthropic/claude-sonnet-5.5",
    "reasoning": "low",
    "maxSteps": 24,
    "maxCallsPerStep": 8,
    "externalCalls": 8,
    "deadlineMs": 300000,
    "maxOutputTokens": 8000,
    "contextChars": 400000
  },
  "round": {
    "model": "anthropic/claude-haiku-5.5",
    "reasoning": "none",
    "maxSteps": 6,
    "maxCallsPerStep": 4,
    "externalCalls": 0,
    "deadlineMs": 45000,
    "maxOutputTokens": 1500,
    "contextChars": 200000
  },
  "conversationTtlSeconds": 86400,
  "turnsPerDay": 300
}
```

`BRAVE_SEARCH_API_KEY` turns on web research. `OPENROUTER_API_KEY` is the model
key the rest of Daisy's AI already uses. Neither policy nor key is set in
`fly.toml`: setting them is a deployment decision.
