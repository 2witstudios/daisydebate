'use client';
import { Announcement } from '../components/announcement/announcement';
import {
  notificationChannelsOf,
  notificationKinds,
  type NotificationChannel,
  type NotificationChoices,
  type NotificationKind,
} from '@daisy/protocol/notifications';
import {
  choiceField,
  chosen,
} from '../../features/notifications/preference-form';
import {
  initialSaveForm,
  saveNotice,
  saveRefused,
  type SaveFormState,
} from '../../features/forms/save-form';
import { Button } from '../components/button/button';
import { useFormAction, type FormAction } from '../form-action/form-action';

const kindLabel: Record<NotificationKind, string> = {
  judge_assigned: 'I am assigned to judge',
  judge_replaced: 'My judging assignment is replaced',
  judge_unassigned: 'I am unassigned from judging',
  tournament_draw_changed: 'My tournament draw changes',
  tournament_room_ready: 'My tournament Room is ready',
  tournament_results_released: 'My tournament results are released',
  tournament_entry_answered: 'A host answers my tournament entry',
  tournament_judge_invited: 'I am invited to judge a tournament',
  followed_debater_live: 'A debater I follow is on air',
  recording_ready: 'A recording is ready to watch',
  round_started: 'My Round starts',
  round_decision_released: 'The decision, or my Round analysis, is ready',
  room_invitation: 'A host invites me to a room',
  challenge_received: 'Someone challenges me',
  challenge_accepted: 'Someone accepts my challenge',
  friend_request_received: 'Someone asks to be friends',
  friend_guardian_approval: 'A friend request needs my approval',
  friend_request_accepted: 'Someone accepts my friend request',
  dm_request: 'Someone sends me a message request',
  member_invitation_accepted: 'Someone joins Daisy from my invitation',
  media_release_requested: 'My media release request is sent',
  media_release_declined: 'My media release is declined',
  media_release_signed: 'My media release is signed',
  media_release_club_confirmed: 'My club confirms my media release',
  media_release_withdrawn: 'A media release is withdrawn',
  media_release_club_asked: 'A student asks my club to confirm their release',
  premium_trial_used: 'My free trial is used, with the Premium offer',
};
const channelLabel: Record<NotificationChannel, string> = {
  in_app: 'In Daisy',
  email: 'Email',
};

/**
 * Which notifications reach you, and how: each kind's in-app and email
 * channel (ADR 0124). It shows what was saved (ISSUE-1045), and a kind only
 * offers the channels it is really sent on.
 */
export function NotificationPreferencesForm({
  action,
  choices,
}: {
  readonly action: FormAction<SaveFormState>;
  readonly choices: NotificationChoices;
}) {
  const [answer, post, pending] = useFormAction(
    action,
    initialSaveForm,
    saveRefused,
  );
  const notice = saveNotice(answer);
  return (
    <form
      action={post}
      aria-label="Notification preferences"
      className="flex flex-col gap-3"
    >
      {notificationKinds.map((kind) => (
        <fieldset key={kind} className="flex flex-col gap-1">
          <legend className="text-base text-ink">{kindLabel[kind]}</legend>
          <div className="flex flex-wrap gap-4">
            {notificationChannelsOf(kind).map((channel) => (
              <label
                key={channel}
                className="flex items-center gap-2 text-sm text-ink-muted"
              >
                <input
                  type="checkbox"
                  name={choiceField(kind, channel)}
                  aria-label={`${kindLabel[kind]}: ${channelLabel[channel]}`}
                  defaultChecked={chosen(choices, kind, channel)}
                />{' '}
                {channelLabel[channel]}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="secondary" disabled={pending}>
          Save
        </Button>
        {notice ? (
          <Announcement
            as="p"
            kind="progress"
            className="text-sm text-ink-muted"
          >
            {notice}
          </Announcement>
        ) : null}
      </div>
    </form>
  );
}
