import { isNamedSeat } from '@daisy/protocol/round-view';
import { isOpenRoomStatus, type RoomView } from '@daisy/protocol/room-contract';
import Link from 'next/link';
import type { InviteFormState } from '../../../features/member-invitations/invite-form';
import type { InvitationFormState } from '../../../features/room-invitations/submit';
import type { RoomFormState } from '../../../features/rooms/command-answer';
import type { FormAction } from '../../form-action/form-action';
import { ROOM_SETUP_HREF, roomMeta, roomStatus } from './room-labels';
import { CloseRoom } from './close-room';
import { InvitePeople } from './invite-people';
import { RoomInvite } from './room-invite';
import { drawnTopicLabel } from '../../../features/debate-room/vocabulary';
import { ROOM_TITLE, ROOM_TITLE_ID } from './room-setup-modal';

/** The resolution, with what each side argues. */
export function RoomResolution({
  view,
}: {
  readonly view: Pick<RoomView, 'topic' | 'capabilities' | 'config'>;
}) {
  return (
    <section
      aria-labelledby="room-resolution-title"
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-raised px-6 py-5"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id="room-resolution-title"
          className="text-xs font-bold tracking-wide text-ink-muted uppercase"
        >
          Resolution
        </h2>
        {view.capabilities.canEdit ? (
          <a
            href={ROOM_SETUP_HREF}
            className="ml-auto inline-flex min-h-room-target items-center text-sm font-strong"
          >
            Edit
          </a>
        ) : null}
      </div>
      {view.topic === null ? (
        <p className="font-display text-2xl leading-tight text-ink-muted">
          {view.config.resolutionDraw.enabled
            ? drawnTopicLabel
            : 'Waiting for the tournament to release the resolution'}
        </p>
      ) : (
        <p className="font-display text-2xl leading-tight font-semibold wrap-anywhere">
          {view.topic}
        </p>
      )}
      <p className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <span>
          <span className="font-strong text-hue-sky">Affirmative</span>{' '}
          <span className="text-ink-muted">argues for it</span>
        </span>
        <span>
          <span className="font-strong text-hue-clay">Negative</span>{' '}
          <span className="text-ink-muted">argues against it</span>
        </span>
      </p>
    </section>
  );
}

/**
 * The room's name is the page title; its status and meta read as one line
 * each. A room number (ISSUE-582) prefixes the name once rooms carry one.
 */
export function AssemblyHeader({
  view,
  actorId,
  roomNumber,
  commandIds,
  commandAction,
  invitationAction,
  newcomerAction = null,
}: {
  readonly view: RoomView;
  readonly actorId: string;
  readonly roomNumber?: number;
  readonly commandIds: { readonly close: string };
  readonly commandAction: FormAction<RoomFormState>;
  readonly invitationAction: FormAction<InvitationFormState>;
  /** Invite someone not on Daisy yet to this Room (LAUNCH-13.8). */
  readonly newcomerAction?: FormAction<InviteFormState> | null;
}) {
  const hostOfOpenRoom =
    view.capabilities.host && isOpenRoomStatus(view.status);
  const seated = view.participants
    .filter(isNamedSeat)
    .some((seat) => seat.actorId === actorId);
  return (
    <header className="flex flex-col gap-3">
      <Link
        href="/lobby"
        className="inline-flex min-h-12 items-center self-start text-sm text-ink-muted"
      >
        ‹ Lobby
      </Link>
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-strong text-hue-teal">
            {roomStatus(view)}
          </p>
          <h1
            id={ROOM_TITLE_ID}
            {...{ [ROOM_TITLE]: '' }}
            tabIndex={-1}
            className="font-display text-3xl leading-tight font-semibold tracking-tight wrap-anywhere"
          >
            {roomNumber === undefined ? null : (
              <span className="text-ink-muted">Room {roomNumber} · </span>
            )}
            {view.title}
          </h1>
          <p className="text-sm text-ink-muted">{roomMeta(view).join(' · ')}</p>
          {view.capabilities.host && !seated ? (
            <p className="text-sm font-strong">
              You’re hosting · not in a seat
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <RoomInvite
            roomId={view.id}
            visibility={view.visibility}
            label="Copy invite link"
          />
          {hostOfOpenRoom ? (
            <InvitePeople
              invitations={view.invitations}
              action={invitationAction}
              competitor={view.rules.sides.length > 0 ? 'side' : 'speaker'}
              newcomer={
                newcomerAction
                  ? { roomId: view.id, action: newcomerAction }
                  : null
              }
            />
          ) : null}
          {hostOfOpenRoom ? (
            <CloseRoom
              version={view.version}
              commandId={commandIds.close}
              action={commandAction}
            />
          ) : null}
        </div>
      </div>
    </header>
  );
}
