import { MemoryStorage } from '../../lib/storage.test-support';
import { mayResumeTab, resumeOwnershipStaleMs } from './resume';
import { assert, setupRitewayBun, test } from 'riteway/bun';
import {
  claimOwnership,
  heartbeatOwnership,
  isLateDisplacedWrite,
  readOwnership,
  readTakeover,
  recordTakeover,
  releaseOwnership,
  resumeOwnershipHeartbeatMs,
  resumeOwnershipKey,
  resumeTakeoverKey,
  sweepExpiredClaims,
} from './resume-ownership';

setupRitewayBun();

const actor = 'actor-a';
const round = 'round-1';

test('an unowned, foreign-fresh and stale claim resolve to take-over, defer and take-over', () => {
  const now = 10_000;
  assert({
    given:
      'no claim, a fresh foreign claim, my own fresh claim, and a claim past the grace',
    should:
      'take over when nothing fresh stands, defer only to a fresh foreign owner, and resume on my own claim',
    actual: [
      mayResumeTab('ski', { owner: null, claimedAtMs: null }, now),
      mayResumeTab('ski', { owner: 'theirs', claimedAtMs: now }, now),
      mayResumeTab('ski', { owner: 'ski', claimedAtMs: now }, now),
      mayResumeTab(
        'ski',
        { owner: 'gone', claimedAtMs: now - resumeOwnershipStaleMs },
        now,
      ),
    ],
    expected: ['take-over', 'defer', 'resume', 'take-over'],
  });
});

test('a stored claim reads back validated, and garbage reads as unowned', () => {
  const storage = new MemoryStorage();
  claimOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'ski',
    nowMs: 5_000,
  });
  const held = readOwnership(storage, actor, round);
  storage.setItem(resumeOwnershipKey(actor, round), '{not json');
  const garbage = readOwnership(storage, actor, round);
  storage.setItem(resumeOwnershipKey(actor, round), '{"owner":5}');
  const wrongShape = readOwnership(storage, actor, round);
  assert({
    given: 'a written claim, unparseable bytes, and a wrong-shaped record',
    should:
      'read the written owner back whole and treat every malformed record as unowned',
    actual: [held, garbage, wrongShape],
    expected: [
      { owner: 'ski', claimedAtMs: 5_000 },
      { owner: null, claimedAtMs: null },
      { owner: null, claimedAtMs: null },
    ],
  });
});

test('a heartbeat refreshes only its own claim and never displaces another tab', () => {
  const storage = new MemoryStorage();
  claimOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'ski',
    nowMs: 5_000,
  });
  heartbeatOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'ski',
    nowMs: 7_000,
  });
  const refreshedMine = readOwnership(storage, actor, round);
  claimOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'theirs',
    nowMs: 8_000,
  });
  heartbeatOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'ski',
    nowMs: 9_000,
  });
  const afterForeignHeartbeat = readOwnership(storage, actor, round);
  assert({
    given: 'my claim, my heartbeat, a takeover, then my heartbeat again',
    should:
      'refresh my own claim and leave the foreign owner’s claim untouched',
    actual: [refreshedMine, afterForeignHeartbeat],
    expected: [
      { owner: 'ski', claimedAtMs: 7_000 },
      { owner: 'theirs', claimedAtMs: 8_000 },
    ],
  });
});

test('release steps down only its own claim', () => {
  const storage = new MemoryStorage();
  claimOwnership({
    storage,
    actorId: actor,
    roundId: round,
    tabId: 'ski',
    nowMs: 5_000,
  });
  releaseOwnership({ storage, actorId: actor, roundId: round, tabId: 'other' });
  const foreignStillHeld = readOwnership(storage, actor, round);
  releaseOwnership({ storage, actorId: actor, roundId: round, tabId: 'ski' });
  assert({
    given: 'my claim released first by another tab, then by me',
    should:
      'ignore the foreign release and remove the claim when its owner asks',
    actual: [foreignStillHeld, readOwnership(storage, actor, round)],
    expected: [
      { owner: 'ski', claimedAtMs: 5_000 },
      { owner: null, claimedAtMs: null },
    ],
  });
});

test('a future-dated advisory record cannot defer recovery indefinitely', () => {
  assert({
    given: 'an untrusted ownership timestamp ahead of the current clock',
    should: 'allow bounded recovery rather than defer until the forged future',
    actual: mayResumeTab(
      'mine',
      { owner: 'foreign', claimedAtMs: 1_000_000 },
      10_000,
    ),
    expected: 'take-over',
  });
});

test('the sweep removes only stale or unreadable claims', () => {
  const storage = new MemoryStorage();
  claimOwnership({
    storage,
    actorId: 'a',
    roundId: 'dead',
    tabId: 't',
    nowMs: 1,
  });
  claimOwnership({
    storage,
    actorId: 'a',
    roundId: 'live',
    tabId: 't',
    nowMs: 10_000,
  });
  storage.setItem(resumeOwnershipKey('a', 'broken'), 'not json');
  storage.setItem('daisy:unrelated', 'keep');
  sweepExpiredClaims(storage, 10_001);
  assert({
    given:
      'a stranded claim, a fresh claim, a broken claim and an unrelated key',
    should: 'keep only the fresh claim and the unrelated key',
    actual: [
      storage.getItem(resumeOwnershipKey('a', 'dead')),
      storage.getItem(resumeOwnershipKey('a', 'live')) !== null,
      storage.getItem(resumeOwnershipKey('a', 'broken')),
      storage.getItem('daisy:unrelated'),
    ],
    expected: [null, true, null, 'keep'],
  });
});

test('a claim with a field this deploy does not know still reads as owned', () => {
  const storage = new MemoryStorage();
  storage.setItem(
    resumeOwnershipKey(actor, round),
    JSON.stringify({ owner: 'later', claimedAtMs: 5_000, added: 1 }),
  );
  assert({
    given: 'a claim written with a key a later deploy added',
    should: 'read its owner and time, dropping the unknown key',
    actual: readOwnership(storage, actor, round),
    expected: { owner: 'later', claimedAtMs: 5_000 },
  });
});

test('only the displaced holder’s own write within a heartbeat gives way to a takeover', () => {
  const takeover = { owner: 'mine', displaced: 'old', atMs: 10_000 };
  const claim = (owner: string, claimedAtMs: number) => ({
    owner,
    claimedAtMs,
  });
  assert({
    given:
      'my takeover of old at 10 s, then claims by old just after and a heartbeat later, by a third tab, by me, and with no takeover',
    should: 'treat only old’s claim inside the heartbeat as a late write',
    actual: [
      isLateDisplacedWrite(takeover, 'mine', claim('old', 9_000)),
      isLateDisplacedWrite(takeover, 'mine', claim('old', 12_000)),
      isLateDisplacedWrite(
        takeover,
        'mine',
        claim('old', 10_000 + resumeOwnershipHeartbeatMs),
      ),
      isLateDisplacedWrite(takeover, 'mine', claim('third', 10_100)),
      isLateDisplacedWrite(takeover, 'mine', claim('mine', 10_100)),
      isLateDisplacedWrite(
        { ...takeover, owner: 'third' },
        'mine',
        claim('old', 10_100),
      ),
      isLateDisplacedWrite(null, 'mine', claim('old', 10_100)),
    ],
    expected: [true, true, false, false, false, false, false],
  });
});

test('a takeover record goes with its claim, on release and on sweep', () => {
  const storage = new MemoryStorage();
  const take = (roundId: string) => {
    claimOwnership({
      storage,
      actorId: actor,
      roundId,
      tabId: 'ski',
      nowMs: 5_000,
    });
    recordTakeover({
      storage,
      actorId: actor,
      roundId,
      tabId: 'ski',
      displaced: null,
      nowMs: 5_000,
    });
  };
  take(round);
  take('round-2');
  const recorded = readTakeover(storage, actor, round);
  releaseOwnership({ storage, actorId: actor, roundId: round, tabId: 'ski' });
  sweepExpiredClaims(storage, 5_000 + resumeOwnershipStaleMs);
  assert({
    given: 'two takeovers, one released by its owner, the other left to expire',
    should: 'read the takeover back, then leave neither record behind',
    actual: [
      recorded,
      storage.getItem(resumeTakeoverKey(actor, round)),
      storage.getItem(resumeTakeoverKey(actor, 'round-2')),
    ],
    expected: [{ owner: 'ski', displaced: null, atMs: 5_000 }, null, null],
  });
});
