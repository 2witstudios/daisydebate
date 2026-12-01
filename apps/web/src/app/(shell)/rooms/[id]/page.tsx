import { systemId } from '@daisy/clock';
import { createAppError } from '@daisy/errors';
import { idSchema } from '@daisy/protocol/primitives';
import { roomRefusalSchema } from '@daisy/protocol/room-read';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import type { SearchParams } from '../../../../features/access/decision';
import {
  commandRefusedNotice,
  commandUnacknowledgedNotice,
  type RoomNotice,
} from '../../../../features/rooms/command-answer';
import { roomCommandIds } from '../../../../features/rooms/room-command-ids';
import { roomWatchHref } from '../../../../features/watch/routes';
import { requireAccess } from '../../../../features/access/page-access';
import { requestIdentity } from '../../../../lib/page-reads';
import { requestWatchableRoundOfRoom } from '../../../../features/spectating/page-reads';
import { RoomLive } from '../../../../ui/rooms/room-page/room-live';
import { roomTemplates } from '../../play/actions';
import {
  roomAssembly,
  roomConsentIntent,
  signContentWaiverAction,
  roomCommandAction,
  submitRoomFormAction,
  saveRoomSettingsAction,
  roomInvitationAction,
} from './actions';
import { roomChatReaderOf } from '../../../../features/messaging/room-community/room-chat-reader';
import { roomChatProps } from './chat/chat-props';
import { MediaDocument } from '../../../../ui/round-media/media-document';
import { sendInvitationAction } from '../../invitations/actions';
import { requestInvitationEmailOffered } from '../../../../features/member-invitations/page-reads';

export const metadata: Metadata = { title: 'Room' };

/**
 * Renders the room once per navigation. After hydration room sync keeps it
 * current from the room resource and its doorbell, never by re-rendering
 * this route (ADR 0066).
 */
export default async function RoomRoute({
  params,
  searchParams,
}: {
  readonly params: Promise<{ id: string }>;
  readonly searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  // Watching needs no account: someone who cannot enter the Room still reaches
  // its released Round. A member's own read below says the same (WATCH-6).
  if (
    idSchema.safeParse(id).success &&
    (await requestIdentity()).state !== 'member'
  ) {
    const roundId = await requestWatchableRoundOfRoom(id);
    const watch = roomWatchHref(
      roundId === null ? null : { kind: 'broadcast', roundId },
    );
    if (watch) redirect(watch);
  }
  const identity = await requireAccess(`/rooms/${id}`, searchParams);
  if (!idSchema.safeParse(id).success) notFound();
  if (identity.state !== 'member') throw createAppError('AUTHORIZATION');
  const [result, catalog] = await Promise.all([
    roomAssembly(id),
    roomTemplates(),
  ]);
  if (result.kind === 'missing') notFound();
  if (result.kind !== 'found' || catalog.kind !== 'found')
    throw createAppError('INFRASTRUCTURE');
  const view = result.view;
  const watch = roomWatchHref(view.watch);
  if (watch) redirect(watch);
  return (
    <div className="room-page mx-auto flex w-full max-w-dash-column flex-col gap-6 px-6 py-8 max-narrow:px-4">
      <MediaDocument />
      <RoomLive
        view={view}
        ids={roomCommandIds(view, () => systemId.next())}
        actorId={identity.principal.actorId}
        viewerLabel={identity.username}
        bots={catalog.bots}
        choices={catalog.choices}
        socketUrl={result.socketUrl}
        notice={noticeOf(await searchParams)}
        commandAction={roomCommandAction.bind(null, id)}
        waiverAction={signContentWaiverAction.bind(null, id)}
        detailsAction={submitRoomFormAction.bind(null, id)}
        settingsAction={saveRoomSettingsAction.bind(null, id)}
        read={roomAssembly.bind(null, id)}
        send={roomConsentIntent.bind(null, id)}
        invitationAction={roomInvitationAction.bind(null, id)}
        newcomer={{
          action: sendInvitationAction,
          // Only a host sees the dialog, so only a host's age is read.
          emailOffered: view.capabilities.host
            ? await requestInvitationEmailOffered()
            : false,
        }}
        chat={await roomChatProps(
          id,
          identity.principal.actorId,
          result.socketUrl,
          roomChatReaderOf(view, identity.principal.actorId),
        )}
      />
    </div>
  );
}

/** The notice a native post returned with: a closed vocabulary, never echoed text. */
function noticeOf(params: SearchParams): RoomNotice | null {
  if (params.notice === commandUnacknowledgedNotice)
    return { kind: 'unacknowledged' };
  if (params.notice !== commandRefusedNotice) return null;
  const reason = roomRefusalSchema.safeParse(params.reason);
  return { kind: 'refused', reason: reason.success ? reason.data : null };
}
