'use client';

import { Button } from '../components/button/button';
import type { Dispatch } from 'react';
import type { Clock } from '@daisy/clock';
import { unreadByChannel } from '../../features/debate-room/chat';
import { Icon } from '../components/icon/icon';
import type { RoomAction, RoomState } from './room-state';
import type { RoundSnapshot } from './round';
import { ChatThread, Composer } from './threads';

/** What a sidebar panel reads and writes. */
export type PanelProps = {
  readonly round: RoundSnapshot;
  readonly state: RoomState;
  readonly dispatch: Dispatch<RoomAction>;
  readonly clock: Clock;
};

export function Badge({ count }: { readonly count: number }) {
  if (count === 0) return null;
  return (
    <span className="min-w-4 rounded-round bg-live px-1 text-center text-xs font-bold text-background tabular-nums">
      {count}
    </span>
  );
}

/** Channels and direct messages; a thread opens in their place. */
export function ChatPanel({ round, state, dispatch, clock }: PanelProps) {
  const unread = unreadByChannel(
    state.messages,
    round.channels,
    state.readMarkers,
    round.self.id,
  );
  const channel = round.channels.find((c) => c.id === state.openChannelId);
  if (channel)
    return (
      <>
        <div className="flex shrink-0 items-center gap-1 border-b border-border pr-4 pl-1">
          <Button
            variant="icon"
            type="button"
            aria-label="Back to channels"
            onClick={() => dispatch({ type: 'channel/list' })}
            size="room"
          >
            <Icon name="chevronLeft" size={16} />
          </Button>
          <h2 className="truncate text-sm font-strong"># {channel.title}</h2>
        </div>
        <ChatThread
          messages={state.messages.filter((m) => m.channelId === channel.id)}
          selfId={round.self.id}
        />
        <Composer label={`Message # ${channel.title}`} />
      </>
    );
  return (
    <nav
      aria-label="Channels"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3"
    >
      <section className="flex flex-col gap-px">
        <h2 className="px-2 pb-1 text-xs font-strong text-ink-muted">
          Channels
        </h2>
        {round.channels.map((c) => (
          <Button
            variant="row"
            key={c.id}
            type="button"
            size="room"
            className="w-full"
            onClick={() =>
              dispatch({
                type: 'channel/open',
                channelId: c.id,
                now: clock.now(),
              })
            }
          >
            <span className="min-w-0 flex-1 truncate"># {c.title}</span>
            <Badge count={unread[c.id] ?? 0} />
          </Button>
        ))}
      </section>
      <section className="flex flex-col gap-px">
        <h2 className="px-2 pb-1 text-xs font-strong text-ink-muted">
          Direct messages
        </h2>
        <p className="px-2 text-sm text-ink-muted">None</p>
      </section>
    </nav>
  );
}
