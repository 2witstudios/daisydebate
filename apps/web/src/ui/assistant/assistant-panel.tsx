'use client';

import type { AssistantPlace } from '@daisy/protocol/assistant-turn';
import { noticeText } from '../../features/assistant/panel/panel-state';
import { Announcement } from '../components/announcement/announcement';
import { Button } from '../components/button/button';
import type { DocumentDesk } from '../documents/document-desk';
import { AssistantComposer } from './assistant-composer';
import { AssistantThread } from './assistant-thread';
import { PendingActions } from './pending-actions';
import { useAssistant } from './use-assistant';

type Props = {
  /** Where this conversation is: Prep, or the Round it is opened in. */
  readonly place: AssistantPlace;
  /** The open documents the Assistant works beside; null where there are none. */
  readonly desk: DocumentDesk | null;
};

/**
 * The Assistant's panel, wherever a place opens it: the conversation, what
 * waits for the member, and where they write. It is a view over its driver
 * and holds nothing but what is being typed.
 */
export function AssistantPanel({ place, desk }: Props) {
  const [state, driver] = useAssistant(place, desk);
  const last = state.entries.at(-1);
  const silent =
    state.turn === 'running' &&
    (last?.from !== 'assistant' ||
      (last.text === '' && last.activity.length === 0));
  return (
    <>
      {state.standing === 'ready' && state.entries.length === 0 ? (
        <p className="flex-1 p-4 text-sm text-ink-muted">
          {place.kind === 'round'
            ? 'Ask what was said, what to answer, or to pull something from your files.'
            : 'Ask it to research a topic, draft or format a case, or find something in your files.'}
        </p>
      ) : (
        <AssistantThread entries={state.entries} working={silent} />
      )}
      <PendingActions
        pending={state.pending}
        decisions={state.decisions}
        onDecide={(actionId, decision) =>
          void driver?.decide(actionId, decision)
        }
      />
      {state.notice ? (
        <Announcement
          as="p"
          kind={state.notice === 'cancelled' ? 'progress' : 'problem'}
          className="px-3 pb-2 text-xs text-ink-muted"
        >
          {noticeText[state.notice]}
        </Announcement>
      ) : null}
      {state.standing === 'unavailable' ? (
        <Announcement
          as="p"
          kind="problem"
          className="px-3 pb-2 text-xs text-ink-muted"
        >
          {noticeText.unavailable}
        </Announcement>
      ) : null}
      {state.entries.length > 0 && state.turn === 'idle' ? (
        <div className="flex justify-end px-3">
          <Button
            variant="quiet"
            type="button"
            onClick={() => void driver?.reset()}
          >
            New conversation
          </Button>
        </div>
      ) : null}
      <AssistantComposer
        running={state.turn === 'running'}
        disabled={driver === null || state.standing !== 'ready'}
        onSend={(text) => void driver?.send(text)}
        onStop={() => driver?.stop()}
      />
    </>
  );
}

/** What a place shows where the Assistant is not released to this member. */
export function AssistantComingSoon() {
  return (
    <p className="flex-1 p-4 text-sm text-ink-muted">
      The Assistant is coming soon.
    </p>
  );
}
