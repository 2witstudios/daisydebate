import Link from 'next/link';
import type { ClubSeatsView } from '../../features/clubs/views';
import { buttonClass } from '../components/button/button-class';

type Seat = ClubSeatsView['seats'][number];

type Ladder = 'youth' | 'open';

/**
 * One official lobby and the seat holders who debate in it: the ladders it
 * fits, both when a single lobby admits anyone.
 */
export type RoundLadder = {
  readonly ladders: readonly Ladder[];
  /** The official standing lobby that fits this ladder (ADR 0162). */
  readonly lobby: { readonly id: string; readonly name: string };
  readonly holders: readonly Pick<Seat, 'userId' | 'name' | 'username'>[];
};

const ladderName = { youth: 'Youth', open: 'Open' } as const;
const roomName = { youth: 'a Youth Room', open: 'an Open Room' } as const;
const label = (ladders: readonly Ladder[]) =>
  ladders.map((ladder) => ladderName[ladder]).join(' and ');
const room = (ladders: readonly Ladder[]) =>
  ladders.length === 1 ? roomName[ladders[0]!] : 'a Room';

/**
 * Hold a first official Round from the club (LAUNCH-19.10): for each ladder
 * with seat holders, open a Room in the official lobby that fits them and
 * invite them there by username. The Room's own create path rechecks the
 * lobby; its Invite people dialog sends the invitations.
 */
export function HoldARound({
  ladders,
}: {
  readonly ladders: readonly RoundLadder[];
}) {
  if (ladders.length === 0) return null;
  return (
    <section
      aria-labelledby="hold-a-round-heading"
      className="flex flex-col gap-4 rounded-xl bg-surface p-6 shadow-1"
    >
      <h2 id="hold-a-round-heading" className="font-display text-xl font-bold">
        Hold a Round
      </h2>
      <ul className="flex flex-col gap-4">
        {ladders.map(({ ladders: fits, lobby, holders }) => (
          <li key={lobby.id} className="flex flex-col gap-2">
            <strong>
              {label(fits)} · {lobby.name}
            </strong>
            <span className="text-sm text-ink-muted">
              Invite from the Room:{' '}
              {holders
                .map((holder) =>
                  holder.username ? `@${holder.username}` : holder.name,
                )
                .join(', ')}
            </span>
            <Link
              href={`/play/room?lobby=${encodeURIComponent(lobby.id)}`}
              className={`${buttonClass('primary')} self-start`}
            >
              Open {room(fits)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
