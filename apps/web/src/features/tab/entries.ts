import { instantMs } from '@daisy/clock';
import type {
  EntryListView,
  JudgeListView,
  JudgeSlot,
  ListedEntry,
} from '@daisy/protocol/lobby/entry-read';
import { unavailableAction, type TabAction } from './action';
import type { EventSwitch } from './setup';

export type EntryStatus =
  'accepted' | 'not_answered' | 'waiting_guardian' | 'declined' | 'withdrawn';
export const entryStatusLabels: Readonly<Record<EntryStatus, string>> = {
  accepted: 'Accepted',
  not_answered: 'Awaiting approval',
  waiting_guardian: 'Waiting on a guardian',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};
/**
 * An entry's state as the host's roster names it: who it waits on, or how
 * it ended. Only `not_answered` waits on the host.
 */
export const entryStatusOf = (entry: ListedEntry): EntryStatus => {
  switch (entry.status) {
    case 'withdrawn':
    case 'declined':
    case 'accepted':
      return entry.status;
    case 'pending':
      return entry.minor !== null &&
        entry.minor.managedBy === null &&
        entry.invitation === null
        ? 'waiting_guardian'
        : 'not_answered';
  }
};

type HostEntryRow = {
  readonly id: string;
  readonly name: string;
  readonly facts: string;
  readonly status: EntryStatus;
};

/** The entries one responsible adult answers for. */
type EntryGroup = {
  readonly kind: EntryListView['groups'][number]['responsible']['kind'];
  readonly name: string;
  readonly enteredBy: string | null;
  readonly summary: string;
  /** Whether the group still owes judges. */
  readonly short: boolean;
  readonly entries: readonly HostEntryRow[];
  readonly more: TabAction | null;
};

export type EntriesTabs = {
  readonly debaters: number;
  readonly judges: number;
};

export type HostEntries = {
  readonly event: EventSwitch;
  readonly lede: string;
  readonly tabs: EntriesTabs;
  readonly groups: readonly EntryGroup[];
  readonly note: string;
};

export type JudgeSlotState =
  'judged' | 'away' | 'free' | 'in_draft' | 'room' | 'late';

type TournamentJudgeRow = {
  readonly name: string;
  /** One cell per time slot, in the columns' order. */
  readonly slots: readonly {
    readonly state: JudgeSlotState;
    readonly label: string;
  }[];
  readonly clearedFor: string;
  readonly cleared: boolean;
  readonly judged: number;
  readonly neverJudges: string;
  /** A conflict that holds in every event, such as a judge's own children. */
  readonly conflict: boolean;
};

type JudgeGroup = {
  readonly name: string;
  readonly summary: string;
  readonly remind: TabAction | null;
  readonly judges: readonly TournamentJudgeRow[];
};

/** An invitation that has not put a judge in the pool. */
type JudgeInvitationRow = {
  readonly id: string;
  readonly name: string;
};

/** Invitations apart from the pool: those still waiting, and those declined. */
type JudgeInvitations = {
  readonly unanswered: readonly JudgeInvitationRow[];
  readonly declined: readonly JudgeInvitationRow[];
};

export type HostJudges = {
  readonly lede: string;
  readonly invitations: JudgeInvitations;
  readonly tabs: EntriesTabs;
  readonly slots: readonly {
    readonly id: string;
    readonly label: string;
    readonly needed: number | null;
    readonly free: number;
    readonly placed: number;
  }[];
  readonly defaultSlotId: string | null;
  readonly groups: readonly JudgeGroup[];
  readonly more: TabAction | null;
};

const numberWords = ['no', 'one', 'two', 'three', 'four', 'five'] as const;
const inWords = (count: number): string => numberWords[count] ?? String(count);
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const dayMs = 86_400_000;

/** What a host reads about one entrant, most telling first. */
function entryFacts(view: EntryListView, entry: ListedEntry): string {
  if (entry.invitation !== null) {
    const days = Math.floor(
      (instantMs(view.asOf) - instantMs(entry.invitation.invitedAt)) / dayMs,
    );
    return `no Daisy account yet · invited ${plural(days, 'day')} ago`;
  }
  const standing = entry.events.some((event) => event.id === view.eventId)
    ? entry.rating === null
      ? 'rating not shown'
      : `rating ${entry.rating}`
    : `${entry.events.map((event) => event.name).join(', ')} only`;
  if (entry.minor === null) return standing;
  const managed =
    entry.minor.managedBy === null
      ? ''
      : `, account managed by ${entry.minor.managedBy}`;
  return `${standing} · age ${entry.minor.age}${managed}`;
}

const owing = (owed: number, named: number): string =>
  `owes ${plural(owed, 'judge')}, has ${named}`;

/** A host's entries screen, from the read their gate allowed. */
export function hostEntriesOf(
  view: EntryListView,
  event: EventSwitch,
): HostEntries {
  const {
    accepted,
    pending,
    declined,
    withdrawn,
    judges,
    rooms,
    judgesNeeded,
  } = view.counts;
  return {
    event,
    lede: `${accepted} entries accepted${pending > 0 ? `, ${pending} awaiting approval` : ''}. ${judges} accepted eligible judges; ${judgesNeeded === null ? 'panel demand is not shown' : `${rooms} rooms need ${judgesNeeded}`}.`,
    tabs: { debaters: accepted + pending + declined + withdrawn, judges },
    groups: view.groups.map((group) => {
      const { responsible } = group;
      const name =
        responsible.kind === 'self' ? 'Entered alone' : responsible.name;
      const hidden = group.entryCount - group.entries.length;
      return {
        name,
        kind: responsible.kind,
        enteredBy:
          group.makers.length || group.unknownMakers
            ? `Entered by ${group.makers.map((maker) => maker.name).join(', ')}${group.unknownMakers ? `${group.makers.length ? '; ' : ''}${group.unknownMakers} unknown makers` : ''}`
            : null,
        summary: `${group.entryCount} entries · ${group.judgesOwed === null ? 'judge obligations unconfigured' : group.judgesOwed === 0 ? 'no judges owed' : owing(group.judgesOwed, group.judgesNamed)}`,
        short:
          group.judgesOwed !== null && group.judgesNamed < group.judgesOwed,
        entries: group.entries.map((entry) => ({
          id: entry.id,
          name: entry.name,
          facts: entryFacts(view, entry),
          status: entryStatusOf(entry),
        })),
        more:
          hidden > 0 && responsible.kind !== 'self'
            ? unavailableAction(`${hidden} more from ${name}`)
            : null,
      };
    }),
    note: `${view.groupsNotShown} more schools. Coaches and parents add and withdraw their own entries; you see every change here.`,
  };
}

const slotLabels: Readonly<
  Record<Exclude<JudgeSlot['state'], 'judging'>, string>
> = {
  judged: 'judged',
  away: 'away',
  free: 'free',
  in_draft: 'in draft',
  waiting_for_start: 'waiting for start',
  awaiting_result: 'awaiting result',
};

const slotOf = (slot: JudgeSlot): TournamentJudgeRow['slots'][number] =>
  slot.state === 'judging'
    ? slot.late
      ? { state: 'late', label: `${slot.place} · late` }
      : { state: 'room', label: slot.place }
    : {
        state:
          slot.state === 'waiting_for_start' || slot.state === 'awaiting_result'
            ? 'room'
            : slot.state,
        label: slotLabels[slot.state],
      };

/** A host's judges screen, from the read their gate allowed. */
export function hostJudgesOf(view: JudgeListView): HostJudges {
  const { need } = view;
  const short = view.groups.flatMap((group) =>
    group.responsible.kind === 'school' &&
    group.judgesOwed !== null &&
    group.judgesNamed < group.judgesOwed
      ? [
          ` ${group.responsible.name} still owes ${inWords(group.judgesOwed - group.judgesNamed)}.`,
        ]
      : [],
  );
  const clearedFor = (ids: readonly string[]) =>
    ids.length === view.events.length
      ? `All ${inWords(ids.length)} events`
      : ids
          .flatMap((id) => view.events.filter((event) => event.id === id))
          .map((event) => event.label ?? event.name)
          .join(', ');
  return {
    lede:
      need === null
        ? `${view.counts.judges} accepted eligible judges. ${view.groups.some((group) => group.judgesOwed !== null) ? 'Panel demand is not shown.' : 'Judge obligations unconfigured.'}`
        : `${need.tabRoundName} needs ${need.judgesNeeded} judges in ${need.eventName} and ${need.judgesCounted} ${
            need.counting === 'named' ? 'have been named' : 'are free then'
          }.${short.join('')}`,
    invitations: {
      unanswered: view.invitations
        .filter((invitation) => invitation.status === 'invited')
        .map(({ id, name }) => ({ id, name })),
      declined: view.invitations
        .filter((invitation) => invitation.status === 'declined')
        .map(({ id, name }) => ({ id, name })),
    },
    tabs: view.counts,
    defaultSlotId: view.need?.timeSlotId ?? view.timeSlots.at(-1)?.id ?? null,
    slots: view.timeSlots.map((slot, index) => ({
      id: slot.id,
      label: slot.name,
      needed: slot.judgesNeeded,
      free: view.groups
        .flatMap((group) => group.judges)
        .filter((judge) => judge.slots[index]?.state === 'free').length,
      placed: view.groups
        .flatMap((group) => group.judges)
        .filter((judge) =>
          ['judging', 'in_draft', 'judged'].includes(
            judge.slots[index]?.state ?? '',
          ),
        ).length,
    })),
    groups: view.groups.map((group) => {
      const { responsible } = group;
      const school = responsible.kind === 'school' ? responsible.name : null;
      return {
        name:
          responsible.kind === 'unaffiliated'
            ? 'Not from a school'
            : responsible.name,
        summary:
          group.judgesOwed === null
            ? `${group.judgesNamed} accepted eligible judges · obligations unconfigured`
            : responsible.kind === 'unaffiliated'
              ? 'no one owes them'
              : owing(group.judgesOwed, group.judgesNamed),
        remind:
          school !== null &&
          group.judgesOwed !== null &&
          group.judgesNamed < group.judgesOwed &&
          view.capabilities.manageJudges
            ? unavailableAction('Remind the coach')
            : null,
        judges: group.judges.map((judge) => {
          const never = [
            ...(school === null ? [] : [`${school}'s entries`]),
            // The sample's wording; no stored datum gives a judge's pronoun.
            ...judge.strikes.map((strike) =>
              strike.source === 'entry'
                ? `${strike.entryName}, who struck this judge`
                : strike.entryName,
            ),
          ];
          return {
            name: judge.name,
            slots: judge.slots.map(slotOf),
            cleared: judge.clearedFor.length > 0,
            clearedFor:
              judge.clearedFor.length === 0
                ? 'Not cleared yet'
                : clearedFor(judge.clearedFor),
            judged: judge.judgedCount,
            neverJudges:
              judge.declaredConflict?.note ??
              (never.length === 0 ? 'No one' : never.join(' · ')),
            conflict: judge.declaredConflict !== null,
          };
        }),
      };
    }),
    more:
      view.notShown === null
        ? null
        : unavailableAction(
            `Show ${view.notShown.count} more from ${view.notShown.schoolName}`,
          ),
  };
}
