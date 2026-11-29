'use client';

import { Button } from '../components/button/button';
import type { ChatMessage } from '../../features/debate-room/chat';
import { cn } from '../cn';
import { Icon } from '../components/icon/icon';

const roleInk: Readonly<Record<ChatMessage['author']['role'], string>> = {
  judge: 'text-gold',
  debater: 'text-hue-sky',
  member: 'text-ink',
  system: 'text-ink-faint',
};

/** A channel's messages, oldest first. */
export function ChatThread({
  messages,
  selfId,
}: {
  readonly messages: readonly ChatMessage[];
  readonly selfId: string;
}) {
  return (
    <ol className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {messages.map((m) => (
        <li key={m.id} className="flex flex-col gap-1 text-sm">
          <span
            className={cn(
              'text-xs font-strong',
              m.author.id === selfId ? 'text-hue-clay' : roleInk[m.author.role],
            )}
          >
            {m.author.id === selfId ? 'You' : m.author.name}
          </span>
          <span className="leading-normal">{m.text}</span>
        </li>
      ))}
    </ol>
  );
}

type ComposerProps = {
  readonly label: string;
};

/**
 * The message box. Nothing delivers a round message yet (CHAT-1, ISSUE-420), so the field and Send are shown disabled.
 */
export function Composer({ label }: ComposerProps) {
  return (
    <div className="flex gap-2 border-t border-border p-2">
      <input
        aria-label={label}
        disabled
        className="h-room-target min-w-0 flex-1 rounded-sm border border-border-strong bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
      />
      <Button
        variant="icon-primary"
        size="room"
        type="button"
        aria-label="Send"
        disabled
      >
        <Icon name="send" size={17} />
      </Button>
    </div>
  );
}
