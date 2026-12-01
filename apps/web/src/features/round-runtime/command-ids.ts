import type { RoundCommandEnvelope } from '@daisy/protocol/round-command';
import type { InterjectionKind } from '@daisy/protocol/interjection';
import type { RoundCommand } from '@daisy/protocol/runtime';

/**
 * One intent identifier per control a seat can press: one per command type,
 * and one per interjection kind a request asks as, since a judge may be
 * offered a bench question and a raised hand at once (INTJ-3).
 */
export type RoundCommandIds = Readonly<
  Record<
    | Exclude<RoundCommandEnvelope['command']['type'], 'request_floor'>
    | `request_floor:${InterjectionKind}`,
    string
  >
>;
/** Server seeds hydration; each new canonical revision gets fresh intent identifiers. */
export const roundCommandIds = (nextId: () => string): RoundCommandIds => ({
  strike_resolution: nextId(),
  start_prep: nextId(),
  cancel_prep: nextId(),
  start_speech: nextId(),
  yield: nextId(),
  'request_floor:poi': nextId(),
  'request_floor:bench': nextId(),
  'request_floor:hand': nextId(),
  withdraw_request: nextId(),
  grant_floor: nextId(),
  decline_requests: nextId(),
  end_interjection: nextId(),
  forfeit: nextId(),
  leave: nextId(),
});

/** The intent identifier a control posts: its type's, or its request kind's. */
export const commandIdOf = (
  ids: RoundCommandIds,
  command: RoundCommand,
): string =>
  command.type === 'request_floor'
    ? ids[`request_floor:${command.kind}`]
    : ids[command.type];
