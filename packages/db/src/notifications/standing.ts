import { messagingDmRequestStates } from '@daisy/protocol/messaging/social';
import { roomVisibilities } from '@daisy/protocol/room-contract';
import { memberInvitationStates } from '@daisy/protocol/member-invitation';
import { listedWord } from '../lifecycle-sql';
import {
  notificationKinds,
  type NotificationKind,
} from '@daisy/protocol/notifications';
import { sql, type SQL } from 'drizzle-orm';
import { challengeAccepted, challengeOpen } from '../challenges/open';
import {
  friendRequestOpen,
  friendshipAccepted,
  guardianApprovalStanding,
} from '../friends/standing';
import { broadcastOnAir } from '../live-broadcast-reads';
import { recordingReady } from '../recording-round-reads';
import { roundDecisionReleased, roundUnderway } from '../round-standing';
import { invitationOpen } from '../room-invitations/open';
import { releaseRequestWaiting } from '../media-release-standing';
import { accountIsAdult } from '../account-age';
import { youthRoundSql } from '../youth-round-sql';

/**
 * The rows the inbox read joins, by alias: `n` the notification, `r` its
 * Round, `u` the live account it is about, `rc` the Round's Recording, `i`
 * and `ro` the invitation and its Room, `c` the challenge, `fr` the friendship,
 * `mrq` a media release request, `mr` a release and `mru` its minor, `mca` and
 * `mco` a club ask and its club, `yp` a Youth Round's publication, `dmp` a
 * message request's DM pair, `mi` a member invitation.
 */
export const standingJoins = sql`left join rounds r on r.id=n.round_id
  left join actors a on a.id=n.actor_id
  left join users u on u.id=a.user_id and u.deleted_at is null
  left join recordings rc on rc.round_id=n.round_id
  left join room_invitations i on i.id=n.room_invitation_id
  left join rooms ro on ro.id=i.room_id
  left join challenges c on c.id=n.challenge_id
  left join friendships fr on fr.low_actor_id=n.friendship_low_actor_id
    and fr.high_actor_id=n.friendship_high_actor_id
  left join media_release_requests mrq on mrq.id=n.media_release_request_id
  left join media_releases mr on mr.id=n.media_release_id
  left join users mru on mru.id=mr.user_id and mru.deleted_at is null
  left join media_release_club_asks mca on mca.id=n.media_release_club_ask_id
  left join organizations mco on mco.id=mca.organization_id and mco.closed_at is null
  left join messaging_dm_pairs dmp on dmp.channel_id=n.dm_channel_id
  left join member_invitations mi on mi.id=n.member_invitation_id`;

/**
 * The tournament notifications Tab's own read found standing, as a `jsonb`
 * array of ids (NTF-15). Tab's rows are behind lobby-scoped row security, so Tab reads
 * each lobby in its own scope before this query and hands over the ids;
 * a read that asked Tab nothing passes none.
 */
export type TournamentStanding = SQL;
const noTournamentStanding: TournamentStanding = sql`'[]'::jsonb`;
export const tournamentStanding = (ids: Iterable<string>): TournamentStanding =>
  sql`${JSON.stringify([...ids])}::text::jsonb`;

/**
 * Whether a notification of this kind still stands at `now`: what the
 * subject's own feature publishes (ADR 0144). Notifications owns no status
 * words of its own, so a new kind adds its owner's read here and nowhere else.
 */
const subjectStands = (
  kind: NotificationKind,
  now: SQL,
  tournament: TournamentStanding,
): SQL => {
  switch (kind) {
    case 'followed_debater_live':
      // A follower is sent only to a public Round on air, by a live account.
      return sql`(r.visibility=${listedWord(roomVisibilities, 'public')} and u.username is not null
        and ${broadcastOnAir(sql`n.round_id`)})`;
    case 'recording_ready':
      return recordingReady(sql`rc`);
    case 'round_started':
      return roundUnderway(sql`r`);
    case 'round_decision_released':
      return roundDecisionReleased(sql`r`);
    case 'room_invitation':
      return invitationOpen(now, { invitation: sql`i`, room: sql`ro` });
    case 'challenge_received':
      return challengeOpen(now, sql`c`);
    case 'challenge_accepted':
      return challengeAccepted(now, sql`c`);
    case 'friend_request_received':
      return friendRequestOpen(sql`fr`);
    case 'friend_request_accepted':
      return friendshipAccepted(sql`fr`);
    case 'friend_guardian_approval':
      return guardianApprovalStanding(sql`n`, sql`fr`);
    case 'dm_request':
      // Until the request is answered or withdrawn, only as its sender's,
      // and never across a block either way.
      return sql`(dmp.request_state=${listedWord(messagingDmRequestStates, 'pending')}
        and dmp.request_sender_actor_id=n.actor_id
        and not exists (select 1 from contact_pairs cp
          where cp.low_actor_id=dmp.low_actor_id and cp.high_actor_id=dmp.high_actor_id
            and (cp.low_blocks_high or cp.high_blocks_low)))`;
    case 'member_invitation_accepted':
      // Its person joined and is still a live, named member.
      return sql`(mi.state=${listedWord(memberInvitationStates, 'accepted')}
        and mi.accepted_user_id=u.id and u.username is not null)`;
    case 'media_release_requested':
      return releaseRequestWaiting(now, sql`mrq`);
    case 'media_release_declined':
      return sql`(mrq.id is not null)`;
    case 'media_release_signed':
    case 'media_release_club_confirmed':
    case 'media_release_withdrawn':
      return sql`(mr.id is not null)`;
    case 'media_release_club_asked':
      return sql`(mco.id is not null)`;
    case 'premium_trial_used':
      // That the trial was spent stays true; whether Premium is still offered
      // is ADR 0941's own read, asked by the email at send. The youth rule
      // (LAUNCH-11): only to an adult, never about a Youth Round.
      return sql`(r.id is not null and ${accountIsAdult(sql`n.user_id`)}
        and not ${youthRoundSql(sql`n.round_id`)})`;
    case 'judge_assigned':
    case 'judge_replaced':
    case 'judge_unassigned':
    case 'tournament_draw_changed':
    case 'tournament_room_ready':
    case 'tournament_results_released':
    case 'tournament_entry_answered':
    case 'tournament_judge_invited':
      return sql`(n.id in (select jsonb_array_elements_text(${tournament})))`;
  }
};

/**
 * The one standing rule over every kind: a stored row's subject still stands
 * at `now`. The inbox also asks the in-app choice, an email the email one.
 */
export const notificationStands = (
  now: SQL,
  tournament: TournamentStanding = noTournamentStanding,
): SQL =>
  sql`(${sql.join(
    notificationKinds.map(
      (kind) =>
        sql`(n.kind=${kind} and ${subjectStands(kind, now, tournament)})`,
    ),
    sql` or `,
  )})`;
