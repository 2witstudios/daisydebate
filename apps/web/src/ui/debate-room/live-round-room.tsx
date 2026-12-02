'use client';

import '../../lib/zod-jitless';
import { Announcement } from '../components/announcement/announcement';
import type { FloorChatProps } from '../round-floor/floor-chat';
import type { LocalPublication } from '../../features/round-media/model/media-publication';
import { roundMediaSlot } from '../round-media/media-session';
import { clearAccountResumeRecords } from '../../features/rooms/resume-departure';
import { useRoundMediaTab } from './use-round-media-tab';
import { useRoundAttendance } from './use-round-attendance';
import { createAttendanceReconnect } from '../../features/attendance/reconnect';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { systemId } from '@daisy/clock';
import type { RoundView } from '@daisy/protocol/round-view';
import type { RoundRead } from '../../features/round-runtime/read-round';
import { FreshnessNotice } from '../resource-sync/freshness-notice';
import { useLiveRoundView } from './use-live-round-view';
import type { LeaveLinks } from './leave-room';
import { isCallDebater, liveRoundOf, postRoundCallRoundOf } from './live-round';
import { MediaPageLink } from '../round-media/media-page-link';
import { buttonClass } from '../components/button/button-class';
import { DebateRoom } from './room';
import { AssistantPanel } from '../assistant/assistant-panel';
import type { DocumentDesk } from '../documents/document-desk';
import { useDocumentSaving } from '../documents/use-document-saving';
import { BoundedDocuments } from '../documents/bounded-documents';
import { ManagerWorkspace } from '../documents/document-manager';
import {
  roundCommandIds,
  type RoundCommandIds,
} from '../../features/round-runtime/command-ids';
import type { RoundFormState } from '../../features/round-runtime/command-form';
import type { FormAction } from '../form-action/form-action';
import { OpeningChosen, OpeningStrike } from './opening-strike';
import { OpeningSides } from './opening-sides';
import {
  CALL_RESULT_LINK_ID,
  RoundCommandActions,
} from './round-command-actions';
import { leaveIntent } from '../../features/round-runtime/leave-intent';
import { RoundEndedNotice } from './round-ended';
import { useSecond } from './use-second';
import { useRoundTime } from './use-round-time';
import { ConversationHeldNotice } from './conversation-held-notice';
import { RoundIncidentBanner } from './round-incident-banner';
import { RoundTimeNotice } from './round-time-notice';
import { AttendanceSignedOutNotice } from './attendance-signed-out-notice';

/**
 * The mounted round room: the position derived each second from the
 * round's durable snapshot, the snapshot kept current by round sync from
 * its doorbell and reads, never by re-rendering the route (ADR 0066), and
 * the debater's files saved on the persisted Round. A round this debater no
 * longer debates live leaves for its result page (`RoundCommandActions`),
 * showing the way there meanwhile.
 */
export function LiveRoundRoom({
  view: seed,
  actorId,
  principalId,
  assistant = false,
  renderedAtMs,
  leave,
  leaveAction,
  read,
  socketUrl,
  commandAction,
  commandIds: seedIds,
  mediaSlot,
  attendanceSlot,
  audienceSlot,
  transcript,
  floor,
}: {
  readonly transcript?: ReactNode;
  readonly floor?: FloorChatProps | undefined;
  readonly view: RoundView;
  readonly commandIds: RoundCommandIds;
  readonly commandAction: FormAction<RoundFormState>;
  readonly attendanceSlot?: ReactNode;
  /** Spectator chat, on a non-ranked Round whose host left it on (SPECT-1.4). */
  readonly audienceSlot?: ReactNode;
  readonly mediaSlot?: (view: RoundView) => ReactNode;
  readonly renderedAtMs: number;
  readonly actorId: string;
  readonly principalId: string;
  /** Whether the Assistant answers this member. */
  readonly assistant?: boolean;
  readonly leave: LeaveLinks;
  /** Posts the forfeit that leaving a live Round is (ADR 0070). */
  readonly leaveAction: FormAction<RoundFormState>;
  readonly read: () => Promise<RoundRead>;
  /** The realtime endpoint, or null when realtime is not configured. */
  readonly socketUrl: string | null;
}) {
  const reconnect = useMemo(() => createAttendanceReconnect(), []);
  // One shared round clock: the SSR render instant seeds it, then its own
  // sampler calibrates the seam display and media read.
  const { roundTime, wakeClock } = useRoundTime({
    renderedAtMs,
    clockUrl: `/api/rounds/${seed.id}`,
  });
  const onConnectionOpen = useCallback(() => {
    reconnect.opened();
    wakeClock();
  }, [reconnect, wakeClock]);
  const [synced, driver] = useLiveRoundView({
    view: seed,
    read,
    socketUrl,
    onConnectionOpen,
  });
  const view = synced.value;
  const refresh = useCallback(() => driver?.signal(), [driver]);
  const now = useSecond(renderedAtMs, roundTime);
  // The post-round call keeps this same room on screen (ADR 0127).
  const [callEnded, setCallEnded] = useState(false);
  const endCall = useCallback(() => setCallEnded(true), []);
  const onCall = !callEnded && isCallDebater(view, actorId, now);
  const round = useMemo(
    () =>
      liveRoundOf(view, actorId, now) ??
      (callEnded ? null : postRoundCallRoundOf(view, actorId, now)),
    [view, actorId, now, callEnded],
  );
  const [publication, setPublication] = useState<LocalPublication>(null);
  const tab = useRoundMediaTab(actorId, view);
  const defaultMedia = useMemo(
    () =>
      roundMediaSlot({
        onRefresh: refresh,
        roundTime,
        actorId,
        tab,
        onPublication: setPublication,
        onAccountChanged: clearAccountResumeRecords,
        onCallEnded: endCall,
      }),
    [refresh, roundTime, actorId, tab, endCall],
  );
  const attendance = useRoundAttendance({ view, actorId, reconnect });
  const ids = useMemo(
    () =>
      view.version === seed.version
        ? seedIds
        : roundCommandIds(() => systemId.next()),
    [view.version, seed.version, seedIds],
  );
  // Each accepted command is a new child of one persistent region, so a
  // second "Done." is said too, and the region never mounts holding text.
  const [acknowledged, setAcknowledged] = useState(0);
  const onAnswer = useCallback(
    (answer: RoundFormState) => {
      switch (answer.kind) {
        case 'acknowledged':
          setAcknowledged((count) => count + 1);
          driver?.accepted(answer.view);
          return;
        case 'refused':
        case 'unacknowledged':
          driver?.signal();
          return;
        case 'idle':
        case 'confirming':
        case 'moved':
          return;
      }
    },
    [driver],
  );
  const { sync, notice, save } = useDocumentSaving(principalId, socketUrl);
  const intent = leaveIntent(view, actorId, now);
  const leaving: LeaveLinks = onCall
    ? // The Round is over: leaving the call forfeits nothing and holds no one.
      { ...leave, freed: true, held: false, call: true }
    : intent.kind === 'forfeit'
      ? {
          ...leave,
          forfeit: {
            action: leaveAction,
            commandId: ids.forfeit,
            expectedVersion: intent.expectedVersion,
            participantId: intent.participantId,
          },
        }
      : intent.kind === 'leave'
        ? {
            ...leave,
            forfeit: {
              action: leaveAction,
              commandId: ids.leave,
              expectedVersion: intent.expectedVersion,
              participantId: intent.participantId,
              type: 'leave',
            },
          }
        : {
            ...leave,
            freed: intent.kind === 'freed',
            held: intent.kind === 'held',
          };
  const notices = (
    <>
      {view.opening?.sides ? (
        <OpeningSides
          view={view}
          sides={view.opening.sides}
          actorId={actorId}
        />
      ) : null}
      <FreshnessNotice freshness={synced.freshness} noun="round" />
      <ConversationHeldNotice view={view} nowMs={now} />
      <RoundTimeNotice roundTime={roundTime} />
      {attendance.signedOut ? (
        <AttendanceSignedOutNotice roundId={view.id} />
      ) : null}
      <RoundIncidentBanner checkpoint={view.checkpoint} nowMs={now} />
      {attendanceSlot}
      {view.opening?.draw ? (
        <OpeningChosen view={view} draw={view.opening.draw} actorId={actorId} />
      ) : null}
    </>
  );
  // Each accepted command is said by one region outside the room's two
  // branches, so an answer that also ends this seat's Round is still said.
  const done = (
    <Announcement as="p" kind="progress" className="sr-only">
      {acknowledged > 0 ? <span key={acknowledged}>Done.</span> : null}
    </Announcement>
  );
  return (
    <>
      {done}
      <RoundCommandActions
        view={view}
        actorId={actorId}
        nowMs={now}
        onCall={onCall}
        ids={ids}
        action={commandAction}
        onAnswer={onAnswer}
      >
        {(actions, feedback, form) =>
          round ? (
            <DebateRoom
              key={`${view.id}:${principalId}`}
              transcript={transcript}
              {...(assistant
                ? {
                    assistant: (desk: DocumentDesk) => (
                      <AssistantPanel
                        place={{ kind: 'round', roundId: view.id }}
                        desk={desk}
                      />
                    ),
                  }
                : {})}
              floor={floor}
              notices={
                <>
                  {notices}
                  {feedback}
                  {audienceSlot}
                  {view.opening?.step.step === 'strike' && view.opening.draw ? (
                    <OpeningStrike
                      view={view}
                      opening={view.opening}
                      draw={view.opening.draw}
                      actorId={actorId}
                      nowMs={now}
                      commandId={ids.strike_resolution}
                      post={form.post}
                      pending={form.pending}
                    />
                  ) : null}
                </>
              }
              media={(mediaSlot ?? defaultMedia)(view)}
              publication={publication}
              actions={
                onCall ? (
                  <MediaPageLink
                    id={CALL_RESULT_LINK_ID}
                    href={`/rounds/${view.id}`}
                    className={buttonClass('primary')}
                  >
                    See the result
                  </MediaPageLink>
                ) : (
                  actions
                )
              }
              round={round}
              sync={sync}
              notice={notice}
              save={save}
              leave={leaving}
            />
          ) : (
            <>
              {notices}
              {feedback}
              <RoundEndedNotice
                roundId={view.id}
                actorId={actorId}
                roomId={view.roomId}
              />
              {/* A document is not the Round's, so its end stops no one typing. */}
              <BoundedDocuments>
                <ManagerWorkspace sync={sync} notice={notice} save={save} />
              </BoundedDocuments>
            </>
          )
        }
      </RoundCommandActions>
    </>
  );
}
