import {
  affirmativeSide,
  fourTeams,
  negativeSide,
  sideSeat,
  twoSides,
  type SeatRef,
} from '@daisy/protocol/seats';
import { type FormatDefinition } from '@daisy/protocol/format';
import { type FormatSettings } from '@daisy/protocol/format-settings';
import {
  defaultOfferOf,
  defaultSettingFor,
  type InterjectionKind,
} from '@daisy/protocol/interjection';
import type { CatalogFormat } from './catalog-formats';

/**
 * Daisy's casual templates (TAB-6.18): the shapes beyond one debater a side
 * and one judge that an ordinary Room runs. Each is a casual starting point
 * of Daisy's own, never a league's and never rankable: a panel of three
 * judges, four teams ranked, a speech section ranked by speaker, an open
 * conversation nobody judges, British Parliamentary and a moot court
 * (INTJ-13). No WSDC template ships until its reply-seat choice exists
 * (DEC-508).
 */

const minute = 60_000;
const speechBounds = { min: 30_000, max: 15 * minute };

type Segment = FormatDefinition['segments'][number];

/** One seat's speech of `minutes`. */
const speech = (
  key: string,
  label: string,
  seat: SeatRef,
  minutes: number,
): Segment => ({
  key,
  label,
  type: 'speech',
  speak: { rights: 'one', seat },
  defaultDurationMs: minutes * minute,
});

type Definition = Omit<FormatDefinition, 'configurable' | 'version'>;

/**
 * No prep or draw; a speaker may yield where there are speeches, and the
 * template offers its interjections at Daisy's defaults. A fixed segment
 * keeps its own length.
 */
const casualCapabilities = (
  definition: Definition,
  yieldable: boolean,
  interjections: readonly InterjectionKind[],
  fixed: readonly string[],
): FormatDefinition['configurable'] => ({
  timing: {
    segmentDurationMs: Object.fromEntries(
      definition.segments.map((segment) => [
        segment.key,
        fixed.includes(segment.key)
          ? { min: segment.defaultDurationMs, max: segment.defaultDurationMs }
          : speechBounds,
      ]),
    ),
    countdownMs: { min: 0, max: minute },
  },
  inRoundPrep: null,
  preRoundPrep: null,
  resolutionDraw: null,
  interaction: {
    interjections: interjections.map((kind) =>
      defaultOfferOf(kind, definition),
    ),
    yield: yieldable
      ? { enabledChoices: [true, false], returnsTimeChoices: [true, false] }
      : null,
  },
});

/** The settings every casual template starts from: nothing to spend, a ten-second countdown, its interjections taken. */
const casualSettings = (
  definition: Definition,
  yieldable: boolean,
  interjections: readonly InterjectionKind[],
): FormatSettings => ({
  preRoundPrep: { enabled: false },
  resolutionDraw: { enabled: false },
  inRoundPrep: { enabled: false },
  speechTiming: { countdownMs: 10_000, segmentDurationOverrides: {} },
  interjections: interjections.map((kind) =>
    defaultSettingFor(defaultOfferOf(kind, definition)),
  ),
  yielding: yieldable ? { allowed: true, returnsTime: true } : null,
});

const casual = (
  format: Pick<CatalogFormat, 'id' | 'name' | 'searchTerms' | 'sortOrder'> & {
    readonly definition: Definition;
    readonly yieldable: boolean;
    readonly interjections?: readonly InterjectionKind[];
    /** Segments whose length a Room may not change. */
    readonly fixed?: readonly string[];
  },
): CatalogFormat => ({
  id: format.id,
  name: format.name,
  role: 'template',
  family: 'other',
  leagues: [],
  searchTerms: format.searchTerms,
  sortOrder: format.sortOrder,
  rulesEdition: null,
  sourceUrl: null,
  definition: {
    version: 2,
    ...format.definition,
    configurable: casualCapabilities(
      format.definition,
      format.yieldable,
      format.interjections ?? [],
      format.fixed ?? [],
    ),
  },
  preset: casualSettings(
    format.definition,
    format.yieldable,
    format.interjections ?? [],
  ),
});

/** Two debaters before a panel of three judges; the majority of ballots decides. */
const panelDebate = casual({
  id: 'panel-debate',
  name: 'Three-judge debate',
  searchTerms: 'panel three judges majority debate casual',
  sortOrder: 50,
  yieldable: true,
  definition: {
    sides: [...twoSides],
    seats: {
      sides: { [affirmativeSide]: 1, [negativeSide]: 1 },
      speakers: 0,
      judges: 3,
      moderators: 0,
    },
    outcome: { kind: 'winner' },
    segments: [
      speech('AC', 'Affirmative constructive', sideSeat(affirmativeSide), 4),
      speech('NC', 'Negative constructive', sideSeat(negativeSide), 4),
      speech('AR', 'Affirmative rebuttal', sideSeat(affirmativeSide), 3),
      speech('NR', 'Negative rebuttal', sideSeat(negativeSide), 3),
    ],
  },
});

/** Four teams of one, opening and closing on each bench; the judge ranks the teams. */
const fourTeamDebate = casual({
  id: 'four-team',
  name: 'Four-team debate',
  searchTerms: 'four teams ranked opening closing government opposition',
  sortOrder: 51,
  yieldable: true,
  definition: {
    sides: [...fourTeams],
    seats: {
      sides: Object.fromEntries(fourTeams.map((team) => [team.key, 1])),
      speakers: 0,
      judges: 1,
      moderators: 0,
    },
    outcome: { kind: 'ranking', of: 'sides' },
    segments: fourTeams.map((team) =>
      speech(team.short, team.label, sideSeat(team.key), 5),
    ),
  },
});

const sectionSpeakers = 6;

/** Six speakers give one speech each; the judge ranks the speakers. */
const speechSection = casual({
  id: 'speech-section',
  name: 'Speech section',
  searchTerms: 'speech section six speakers ranked individual events',
  sortOrder: 52,
  yieldable: true,
  definition: {
    sides: [],
    seats: { sides: {}, speakers: sectionSpeakers, judges: 1, moderators: 0 },
    outcome: { kind: 'ranking', of: 'speakers' },
    segments: Array.from({ length: sectionSpeakers }, (_, slot) =>
      speech(
        `S${slot + 1}`,
        `Speaker ${slot + 1}`,
        { kind: 'speaker', slot },
        5,
      ),
    ),
  },
});

/** Two people talk with both microphones open; nobody judges and nothing is decided. */
const openConversation = casual({
  id: 'open-conversation',
  name: 'Open conversation',
  searchTerms: 'open conversation discussion two people unjudged',
  sortOrder: 53,
  yieldable: false,
  definition: {
    sides: [],
    seats: { sides: {}, speakers: 2, judges: 0, moderators: 0 },
    outcome: { kind: 'none' },
    segments: [
      {
        key: 'OPEN',
        label: 'Conversation',
        type: 'open',
        speak: { rights: 'all', lead: null },
        defaultDurationMs: 10 * minute,
      },
    ],
  },
});

/** One BP speech: its team's seat, seven minutes. */
const bpSpeech = (
  key: string,
  label: string,
  team: (typeof fourTeams)[number]['key'],
  slot: number,
) => speech(key, label, sideSeat(team, slot), 7);

/**
 * British Parliamentary (INTJ-13): four teams of two on two benches,
 * Opening and Closing Government and Opposition, eight seven-minute
 * speeches with no prep during the round, and points of information from
 * the other bench at Daisy's defaults. The judge ranks the teams.
 */
const britishParliamentary = casual({
  id: 'british-parliamentary',
  name: 'British Parliamentary',
  searchTerms:
    'british parliamentary bp worlds four teams benches government opposition points of information',
  sortOrder: 54,
  yieldable: true,
  interjections: ['poi'],
  definition: {
    sides: [...fourTeams],
    seats: {
      sides: Object.fromEntries(fourTeams.map((team) => [team.key, 2])),
      speakers: 0,
      judges: 1,
      moderators: 0,
    },
    outcome: { kind: 'ranking', of: 'sides' },
    segments: [
      bpSpeech('PM', 'Prime Minister', 'opening_government', 0),
      bpSpeech('LO', 'Leader of the Opposition', 'opening_opposition', 0),
      bpSpeech('DPM', 'Deputy Prime Minister', 'opening_government', 1),
      bpSpeech(
        'DLO',
        'Deputy Leader of the Opposition',
        'opening_opposition',
        1,
      ),
      bpSpeech('MG', 'Member of the Government', 'closing_government', 0),
      bpSpeech('MO', 'Member of the Opposition', 'closing_opposition', 0),
      bpSpeech('GW', 'Government Whip', 'closing_government', 1),
      bpSpeech('OW', 'Opposition Whip', 'closing_opposition', 1),
    ],
  },
});

const appellant = 'appellant';
const respondent = 'respondent';

/**
 * A moot court (INTJ-13): Appellant and Respondent with two counsel each
 * before a bench, four ten-minute arguments and a fixed three-minute
 * rebuttal for the appellant. The judge questions counsel at once during
 * any argument, for up to two minutes a question, while the clock runs, and
 * decides the appeal. A host may seat more judges in a custom format.
 */
const mootCourt = casual({
  id: 'moot-court',
  name: 'Moot court',
  searchTerms:
    'moot court appellate appeal appellant respondent counsel bench judges questions',
  sortOrder: 55,
  yieldable: true,
  interjections: ['bench'],
  fixed: ['AR'],
  definition: {
    sides: [
      { key: appellant, label: 'Appellant', short: 'App' },
      { key: respondent, label: 'Respondent', short: 'Resp' },
    ],
    seats: {
      sides: { [appellant]: 2, [respondent]: 2 },
      speakers: 0,
      judges: 1,
      moderators: 0,
    },
    outcome: { kind: 'winner' },
    segments: [
      speech('A1', 'Appellant, first counsel', sideSeat(appellant, 0), 10),
      speech('A2', 'Appellant, second counsel', sideSeat(appellant, 1), 10),
      speech('R1', 'Respondent, first counsel', sideSeat(respondent, 0), 10),
      speech('R2', 'Respondent, second counsel', sideSeat(respondent, 1), 10),
      speech('AR', 'Appellant rebuttal', sideSeat(appellant, 0), 3),
    ],
  },
});

export const casualTemplates: readonly CatalogFormat[] = [
  panelDebate,
  fourTeamDebate,
  speechSection,
  openConversation,
  britishParliamentary,
  mootCourt,
];

/** Their ids: the golden two-sided corpus predates them (TAB-6.1). */
export const casualTemplateIds: readonly string[] = casualTemplates.map(
  (format) => format.id,
);
