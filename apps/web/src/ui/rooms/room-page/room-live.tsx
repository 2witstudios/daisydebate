'use client';
import { useNavigation } from '../../edge/use-navigation';
import { Announcement } from '../../components/announcement/announcement';
import { roomWatchHref } from '../../../features/watch/routes';
import type { InviteFormState } from '../../../features/member-invitations/invite-form';
import { roundEntry } from '../../../features/rooms/round-entry';
import { canOfferFreshRoom } from '../../../features/room-runtime/fresh-room';
import { roundLinkOf } from '../../../features/room-runtime/round-link';

import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { browserDocument } from '../../round-media/browser-document';
import { replaceRoute } from '../../round-media/replace-route';
import { systemId } from '@daisy/clock';
import { isOpenRoomStatus } from '@daisy/protocol/room-contract';
import type {
  RoomCastChoice,
  RoomCatalogChoice,
  RoomView,
} from '@daisy/protocol/room-contract';
import { systemScheduler } from '../../edge/realtime-browser';
import { browserSyncEdges } from '../../resource-sync/browser';
import {
  roomNoticeText,
  type RoomFormState,
  type RoomNotice,
} from '../../../features/rooms/command-answer';
import type { RoomCommandIds } from '../../../features/rooms/room-command-ids';
import type { RoomRead } from '../../../features/rooms/read-assembly';
import type { submitAssembly } from '../../../features/rooms/submit-assembly';
import { seedRoomSync } from '../../../features/rooms/room-sync';
import { createRoomSyncDriver } from '../../../features/rooms/room-sync-driver';
import type { FormAction } from '../../form-action/form-action';
import { FreshnessNotice } from '../../resource-sync/freshness-notice';
import { useDriver } from '../../edge/use-driver';
import { AssemblyHeader, RoomResolution } from './assembly-header';
import { RoomSetup } from './room-setup';
import { InvitedNotice } from './invited-notice';
import type { InvitationFormState } from '../../../features/room-invitations/submit';
import { AssemblyDeviceReadiness } from './assembly-device-readiness';
import { RoomRoster } from './room-roster';
import { RoomControls } from './room-controls';
import { RoomSettings } from './room-settings';
import { RoomChat, type RoomChatProps } from '../../room-chat/room-chat';
import { chatAuthorSeat } from './room-labels';
import {
  roomChatHintOf,
  roomChatReaderOf,
} from '../../../features/messaging/room-community/room-chat-reader';
import { RoomSyncContext } from './room-sync-context';
import { MediaPageLink } from '../../round-media/media-page-link';

type Props = {
  readonly view: RoomView;
  readonly ids: RoomCommandIds;
  readonly actorId: string;
  readonly viewerLabel: string;
  readonly bots: readonly RoomCastChoice[];
  /** The picker's catalog for Room setup (FMT-3). */
  readonly choices: readonly RoomCatalogChoice[];
  /** The realtime endpoint, or null when realtime is not configured. */
  readonly socketUrl: string | null;
  /** A native post was not accepted and returned here with its notice. */
  readonly notice: RoomNotice | null;
  readonly commandAction: FormAction<RoomFormState>;
  readonly waiverAction: FormAction<RoomFormState>;
  readonly detailsAction: FormAction<RoomFormState>;
  readonly settingsAction: FormAction<RoomFormState>;
  readonly read: () => Promise<RoomRead>;
  readonly send: (form: FormData) => ReturnType<typeof submitAssembly>;
  readonly invitationAction: FormAction<InvitationFormState>;
  /** Invite someone not on Daisy yet to this Room (LAUNCH-13.8). */
  readonly newcomer?: {
    readonly action: FormAction<InviteFormState>;
    readonly emailOffered: boolean;
  };
  /** The Room chat for this viewer, or null when they may not read it. */
  readonly chat: RoomChatProps | null;
};

/**
 * The room's client owner (ADR 0066): seeded by the server render, kept
 * current by room sync, never by re-rendering the route. A failed read
 * leaves the last view on screen and every section mounted.
 */
export function RoomLive(props: Props) {
  const { view: seedView, ids: seedIds, read, socketUrl } = props;
  const start = useCallback(
    () =>
      createRoomSyncDriver({
        seed: seedRoomSync(seedView, seedIds, systemScheduler.now()),
        read,
        nextId: () => systemId.next(),
        ...browserSyncEdges(socketUrl),
      }),
    [seedView, seedIds, read, socketUrl],
  );
  const [sync, driver] = useDriver(
    () => seedRoomSync(seedView, seedIds, 0),
    start,
  );
  const handle = useMemo(
    () => driver && { accepted: driver.accepted, signal: driver.signal },
    [driver],
  );
  const syncedView = sync.value.view;
  // Synced in place: the page redirects on a fresh load, this covers an open tab.
  const watchHref = roomWatchHref(syncedView.watch);
  const [terminalRound, setTerminalRound] = useState<Pick<
    RoomView,
    'id' | 'roundRef'
  > | null>(() => roundEntry(seedView, props.actorId, null).terminal);
  const entry = roundEntry(syncedView, props.actorId, terminalRound);
  const roundLink = roundLinkOf(syncedView, props.actorId);
  if (entry.terminal !== terminalRound) setTerminalRound(entry.terminal);
  const view = useMemo(
    () => ({ ...syncedView, roundRef: entry.roundRef }),
    [syncedView, entry.roundRef],
  );
  const { ids } = sync.value;
  const router = useRouter();
  useNavigation(router, entry.href || undefined, (navigator, href) =>
    replaceRoute(navigator, browserDocument(), href),
  );
  return (
    <RoomSyncContext value={handle}>
      <AssemblyHeader
        view={view}
        actorId={props.actorId}
        commandIds={ids.header}
        commandAction={props.commandAction}
        invitationAction={props.invitationAction}
        newcomer={props.newcomer ?? null}
      />
      <InvitedNotice
        view={view}
        viewerLabel={props.viewerLabel}
        action={props.invitationAction}
      />
      {view.capabilities.canEdit ? (
        <RoomSetup
          view={view}
          choices={props.choices}
          commandIds={{
            details: ids.header.details,
            settings: ids.settings,
            capture: ids.capture,
          }}
          formatIds={ids.format}
          detailsAction={props.detailsAction}
          settingsAction={props.settingsAction}
          commandAction={props.commandAction}
        />
      ) : null}
      <RoomResolution view={view} />
      <FreshnessNotice freshness={sync.freshness} noun="room" />
      {props.notice ? (
        <Announcement as="p" kind="problem">
          {roomNoticeText(props.notice)}
        </Announcement>
      ) : null}
      <AssemblyDeviceReadiness
        chat={
          // The chat ends with the gathering: an open tab drops it at Start.
          props.chat && isOpenRoomStatus(view.status) ? (
            <RoomChat
              {...props.chat}
              reader={roomChatReaderOf(view, props.actorId)}
              // Until the chat is found; its own metadata decides after.
              readOnlyHint={roomChatHintOf(
                roomChatReaderOf(view, props.actorId),
                props.chat.readOnlyHint,
              )}
              ownerRevision={view.version}
              authorLabel={(actorId) => chatAuthorSeat(view, actorId)}
            />
          ) : null
        }
        main={(start) => (
          <RoomRoster
            view={view}
            viewer={{
              actorId: props.actorId,
              label: props.viewerLabel,
            }}
            bots={props.bots}
            action={props.commandAction}
            commandIds={ids}
            footer={start}
            invitationAction={props.invitationAction}
          />
        )}
        aside={
          <>
            <RoomControls
              view={view}
              commandIds={{ visibility: ids.visibility, capture: ids.capture }}
              commandAction={props.commandAction}
            />
            <RoomSettings view={view} />
          </>
        }
        view={view}
        actorId={props.actorId}
        read={read}
        waiverAction={props.waiverAction}
        send={props.send}
        action={props.commandAction}
        commandIds={ids.readiness}
      />
      {canOfferFreshRoom(view, props.actorId) ? (
        <Link href={`/rooms/${view.id}/rematch`} className="self-start">
          Create a new room
        </Link>
      ) : null}
      {watchHref ? (
        <Link href={watchHref} className="self-start">
          Watch this Round
        </Link>
      ) : null}
      {roundLink ? (
        <MediaPageLink href={roundLink} className="self-start">
          View the round
        </MediaPageLink>
      ) : null}
    </RoomSyncContext>
  );
}
