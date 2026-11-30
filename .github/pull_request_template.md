## Change

What problem does this solve, and what behavior changes?

## PageSpace

Links a reviewer needs to check this change against what was asked (use `/pr`). “none” only for work with no task.

- Tasks:
- Plan:
- Prompt:

Builder: <your pu agent id (PU_AGENT_ID), or "owner">

## Criteria

| Criterion | Code | Test | Evidence |
| --------- | ---- | ---- | -------- |

## Validation

Commands run and results. Explain unavailable checks.

## Changed test assertions

List each changed or deleted assertion with its former expectation and why it
changed. Write “none” when every existing assertion still holds.

## Operational impact

Migration/deployment order, configuration changes, rollback constraints, or “none”.
A configuration schema change names every secret the deploy must stage first,
by app and key, never a value ([changing configuration](docs/operations/deploy-staging.md#changing-configuration)).

## Architecture

Affected ownership boundaries and ADR/dependency documentation updates, or “none”.

## Compliance & telemetry

See [compliance](docs/operations/compliance.md). “none” only when this change
adds no data class, purpose, processor, retention period, log field or
analytics event.

- Compliance page updated for a new data class, purpose, processor or
  retention period:
- Log events registered, with no personal value in any field:
- Consent category declared for any new client-side tracking:
