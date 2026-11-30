import {
  judgeCommandTypes,
  type RoundCommandEnvelope,
  type RoundCommandPrincipal,
  type RoundCommandAuthority,
  type RoundRefusal,
} from '@daisy/protocol/round-command';
import { isJudgeSeat } from '@daisy/protocol/seats';

import {
  bindOwnedRoundSeat,
  roundPrincipalAdmitted,
  runScopeMatches,
} from './round-principal';
/** Fresh locked facts bind a human session or scoped AgentRun to exactly its seat. */
export function bindRoundCommandPrincipal(input: {
  readonly principal: RoundCommandPrincipal;
  readonly command: RoundCommandEnvelope['command'];
  readonly authority: RoundCommandAuthority;
}):
  | {
      readonly ok: true;
      readonly actorId: string | null;
      readonly participantId: string | null;
    }
  | { readonly ok: false; readonly refusal: RoundRefusal } {
  const { principal, command, authority } = input;
  if (
    (principal.kind === 'agent' && !runScopeMatches(principal, authority)) ||
    !roundPrincipalAdmitted(principal, authority.principalAccess, command.type)
  )
    return { ok: false, refusal: 'not-authorized' };
  const seat = authority.participants.find(
    (p) => p.id === command.participantId,
  );
  // A judge acts only on interjections: asking, sitting down, saying Done.
  if (
    !seat ||
    !seat.eligible ||
    (isJudgeSeat(seat.seat) &&
      !(judgeCommandTypes as readonly string[]).includes(command.type))
  )
    return { ok: false, refusal: 'not-seated' };
  return bindOwnedRoundSeat(principal, seat);
}
