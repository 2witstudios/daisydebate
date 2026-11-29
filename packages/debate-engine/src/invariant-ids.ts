/**
 * Every invariant the engine may reject with, by stable public id. Its own
 * module so the runtime and adapters can reject with a registered id
 * without importing the compositions that wrap them. `spec/invariants.json`
 * registers each id with a fixture and a test (`bun invariants`).
 */
export const debateInvariantIds = {
  panelPlayedRound: 'round.complete.panel-played-round',
  failurePostponesOnly: 'debate.adjudication.failure-postpones-only',
  timestampDecides: 'debate.adjudication.timestamp-decides',
  speechTurnsOnly: 'debate.adjudication.speech-turns-only',
  lastSpeechNeverForfeits: 'debate.adjudication.last-speech-never-forfeits',
  graceCoversReconnect: 'debate.rules.check-in-grace-covers-reconnect',
  speechCoversGrace: 'debate.rules.speech-covers-grace',
  finalizationBufferCoversCommit:
    'debate.rules.finalization-buffer-covers-commit',
  settledPrefixStable: 'debate.availability.settled-prefix-stable',
  checkInWindowOpen: 'debate.check-in.window-open',
  attendanceFinalizedIrreversible: 'debate.adjudication.finalized-irreversible',
  completedIsTerminal: 'round.status.completed.terminal',
  lifecycleMatchesStatus: 'round.lifecycle.matches-status',
  stageMatchesClock: 'round.stage.matches-clock',
  segmentMatchesRules: 'round.segment.matches-rules',
  liveOpenSegmentCount: 'round.live.open-segment-count',
  seatCompleteness: 'round.seats.complete',
  prepRequiresCapability: 'round.prep.requires-capability',
  prepRequiresSpendableSegment: 'round.prep.requires-spendable-segment',
  prepRequiresBudget: 'round.prep.requires-budget',
  startSpeechRequiresPrep: 'round.speech.requires-prep',
  yieldRequiresFloor: 'round.yield.requires-floor',
  interjectionRequiresPolicy: 'round.interjection.requires-policy',
  ratingStateBounded: 'debate.rating.state-bounded',
  ratingVolatilityConverges: 'debate.rating.volatility-converges',
} as const;
