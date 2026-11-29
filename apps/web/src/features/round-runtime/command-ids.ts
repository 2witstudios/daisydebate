import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';
export type RoundCommandIds = Readonly<
  Record<RoundCommandEnvelope['command']['type'], string>
>;
/** Server seeds hydration; each new canonical revision gets fresh intent identifiers. */
export const roundCommandIds = (nextId: () => string): RoundCommandIds => ({
  strike_resolution: nextId(),
  start_prep: nextId(),
  cancel_prep: nextId(),
  start_speech: nextId(),
  yield: nextId(),
  request_floor: nextId(),
  withdraw_request: nextId(),
  grant_floor: nextId(),
  decline_requests: nextId(),
  end_interjection: nextId(),
  forfeit: nextId(),
  leave: nextId(),
});
