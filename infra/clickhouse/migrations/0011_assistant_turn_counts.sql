-- ADR 0940: assistant.turn.ended and assistant.turn.failed carry `steps`, the
-- model calls a turn made, and `toolCalls`, the tool calls it ran. Logger
-- `count` fields, privacy category `none`. Nullable and idempotent like the
-- existing event-field columns.

ALTER TABLE daisy_logs.events ADD COLUMN IF NOT EXISTS steps Nullable(UInt64);
ALTER TABLE daisy_logs.events ADD COLUMN IF NOT EXISTS tool_calls Nullable(UInt64);
