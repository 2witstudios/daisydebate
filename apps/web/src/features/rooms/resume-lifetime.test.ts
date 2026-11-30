import { assert, setupRitewayBun, test } from 'riteway/bun';
import { createResumeLifetime } from './resume-lifetime';
import { markClaimLeft, resumeOwnershipKey } from './resume-ownership';

setupRitewayBun();

const world = () => {
  let nowMs = 10_000;
  const entries = new Map<string, string>();
  const left: string[] = [];
  const ticks = new Set<() => void>();
  const listeners = new Set<() => void>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
  };
  // Another tab's view of localStorage: its own writes at once, everyone
  // else's only once the browser delivers them (catchUp).
  const lagging = () => {
    const seen = new Map(entries);
    return {
      storage: {
        getItem: (key: string) => seen.get(key) ?? null,
        setItem: (key: string, value: string) => {
          seen.set(key, value);
          entries.set(key, value);
        },
        removeItem: (key: string) => {
          seen.delete(key);
          entries.delete(key);
        },
        get length() {
          return seen.size;
        },
        key: (index: number) => [...seen.keys()][index] ?? null,
      },
      catchUp: () => {
        seen.clear();
        entries.forEach((value, key) => seen.set(key, value));
      },
    };
  };
  const tab = (
    tabId: string,
    changed: (owner: boolean) => void,
    successor: { id: string | null } = { id: null },
    view: typeof storage = storage,
  ) =>
    createResumeLifetime({
      actorId: 'actor',
      roundId: 'round',
      tabId,
      storage: view,
      predecessor: {
        read: () => successor.id,
        write: (id) => {
          successor.id = id;
        },
        clear: () => {
          successor.id = null;
        },
      },
      now: () => nowMs,
      holderLeft: () => left.push(tabId),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      schedule: (tick) => {
        ticks.add(tick);
        return () => {
          ticks.delete(tick);
        };
      },
      changed,
    });
  return {
    tab,
    lagging,
    left,
    storage,
    tick: (ms: number) => {
      nowMs += ms;
      [...ticks].forEach((tick) => tick());
    },
    event: () => [...listeners].forEach((listener) => listener()),
  };
};

test('direct route and deferred entry share takeover, stepdown and crash expiry', () => {
  const host = world();
  const first: boolean[] = [],
    second: boolean[] = [];
  const owner = host.tab('first', (value) => first.push(value));
  const deferred = host.tab('second', (value) => second.push(value));
  const initially = [first.at(-1), second.at(-1)];
  deferred.takeOver();
  host.event();
  const afterTakeover = [first.at(-1), second.at(-1)];
  // Simulate a crash: effects disappear without releasing the stored claim.
  deferred.stop(false);
  host.tick(5000);
  const afterCrashWithoutEvents = first.at(-1);
  owner.stop();
  assert({
    given:
      'two direct-route lifetimes, explicit takeover, then a crashed owner with no storage/visibility events',
    should:
      'defer the second media mount, step down old local media on takeover, and wake on bounded expiry',
    actual: [initially, afterTakeover, afterCrashWithoutEvents],
    expected: [[true, false], [false, true], true],
  });
});

test('a holder that heartbeats before it sees a takeover never wins the Round back', () => {
  const host = world();
  const first: boolean[] = [],
    second: boolean[] = [];
  const behind = host.lagging();
  const holder = host.tab(
    'first',
    (value) => first.push(value),
    undefined,
    behind.storage,
  );
  const taker = host.tab('second', (value) => second.push(value));
  taker.takeOver();
  // The holder's heartbeat runs first, on its read from before the takeover.
  host.tick(100);
  const takerAfterStaleHeartbeat = second.at(-1);
  behind.catchUp();
  host.event();
  host.tick(2500);
  assert({
    given:
      'a takeover the holder has not yet read, then the holder’s heartbeat and the taker’s check',
    should:
      'keep the taker owning throughout and step the holder down once it reads the takeover',
    actual: [takerAfterStaleHeartbeat, second, first],
    expected: [true, [false, true], [true, false]],
  });
  holder.stop();
  taker.stop();
});

const leaving = {
  actorId: 'actor',
  roundId: 'round',
} as const;

test('a holder that leaves before it sees a takeover never sends the taker away', () => {
  const host = world();
  const second: boolean[] = [];
  const behind = host.lagging();
  const holder = host.tab('first', () => undefined, undefined, behind.storage);
  const taker = host.tab('second', (value) => second.push(value));
  taker.takeOver();
  markClaimLeft({ storage: behind.storage, ...leaving, tabId: 'first' });
  holder.handOff();
  host.event();
  host.tick(2500);
  assert({
    given:
      'a takeover the holder has not yet read, then the holder’s leave on its older claim',
    should: 'keep the taker owning and report no departure',
    actual: [second, host.left],
    expected: [[false, true], []],
  });
  taker.stop();
});

test('a tab waiting on a holder that left never takes the Round', () => {
  const host = world();
  const owned: boolean[] = [];
  const first = host.tab('first', () => undefined);
  const waiting = host.tab('waiting', (value) => owned.push(value));
  markClaimLeft({ storage: host.storage, ...leaving, tabId: 'first' });
  first.handOff();
  host.tick(2500);
  host.tick(6000);
  assert({
    given: 'the holder leaves and its claim then goes stale',
    should: 'report the departure once and never own the Round',
    actual: [host.left, owned],
    expected: [['waiting'], [false]],
  });
  waiting.stop();
});

test('leaving from a waiting tab costs the holder nothing', () => {
  const host = world();
  const owned: boolean[] = [];
  const holder = host.tab('holder', (value) => owned.push(value));
  const waiting = host.tab('waiting', () => undefined);
  markClaimLeft({ storage: host.storage, ...leaving, tabId: 'waiting' });
  waiting.stop();
  host.tick(6000);
  assert({
    given: 'a leave pressed in a tab holding nothing, then a lapsed heartbeat',
    should: 'keep the holder owning and report no departure',
    actual: [owned, host.left],
    expected: [[true], []],
  });
  holder.stop();
});

// A tab on the deploy before ISSUE-1617 writes only the claim, never a takeover.
const earlierDeployClaim = (owner: string, claimedAtMs: number) =>
  JSON.stringify({ owner, claimedAtMs });

test('a takeover from a tab on the earlier deploy steps this holder down', () => {
  const host = world();
  const owned: boolean[] = [];
  const holder = host.tab('first', (value) => owned.push(value));
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    earlierDeployClaim('earlier', 10_000),
  );
  host.event();
  host.tick(2500);
  assert({
    given: 'a holder, then a takeover written by a tab on the earlier deploy',
    should: 'step down and stay down, so one tab holds the Round',
    actual: owned,
    expected: [true, false],
  });
  holder.stop();
});

test('a holder on the earlier deploy that heartbeats late never wins the Round back', () => {
  const host = world();
  const owned: boolean[] = [];
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    earlierDeployClaim('earlier', 10_000),
  );
  const taker = host.tab('second', (value) => owned.push(value));
  taker.takeOver();
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    earlierDeployClaim('earlier', 12_000),
  );
  host.event();
  const stored = JSON.parse(
    host.storage.getItem(resumeOwnershipKey('actor', 'round')) ?? 'null',
  ) as { owner: string } | null;
  assert({
    given:
      'a takeover from a holder on the earlier deploy, then its heartbeat on a read from before it',
    should:
      'write the takeover again in the shape that deploy reads, and keep owning',
    actual: [owned, stored?.owner, Object.keys(stored ?? {})],
    expected: [[false, true], 'second', ['owner', 'claimedAtMs']],
  });
  taker.stop();
});

test('a holder on the earlier deploy that takes the Round back later gets it', () => {
  const host = world();
  const owned: boolean[] = [];
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    earlierDeployClaim('earlier', 10_000),
  );
  const taker = host.tab('second', (value) => owned.push(value));
  taker.takeOver();
  host.tick(2500);
  host.tick(2500);
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    earlierDeployClaim('earlier', 15_000),
  );
  host.event();
  assert({
    given:
      'a takeover from a holder on the earlier deploy, then that holder’s own press seconds later',
    should:
      'step the taker down, since only a write within a heartbeat is late',
    actual: owned,
    expected: [false, true, false],
  });
  taker.stop();
});

test('a tab that reloads right after a takeover keeps the Round through a late heartbeat', () => {
  const host = world();
  const owned: boolean[] = [];
  const behind = host.lagging();
  const holder = host.tab('first', () => undefined, undefined, behind.storage);
  const successor = { id: null as string | null };
  const taker = host.tab('second', () => undefined, successor);
  taker.takeOver();
  taker.handOff();
  host.tick(100);
  const next = host.tab('second-next', (value) => owned.push(value), successor);
  behind.catchUp();
  host.event();
  host.tick(2500);
  assert({
    given:
      'a takeover, the taker reloading, and the displaced holder’s late heartbeat landing between its documents',
    should: 'let the next document inherit the takeover and own the Round',
    actual: owned,
    expected: [true],
  });
  holder.stop();
  next.stop();
});

test('a tab that reloads before a late heartbeat lands keeps the Round', () => {
  const host = world();
  const owned: boolean[] = [];
  const behind = host.lagging();
  const holder = host.tab('first', () => undefined, undefined, behind.storage);
  const successor = { id: null as string | null };
  const taker = host.tab('second', () => undefined, successor);
  taker.takeOver();
  taker.handOff();
  const next = host.tab('second-next', (value) => owned.push(value), successor);
  host.tick(100);
  host.event();
  behind.catchUp();
  host.event();
  host.tick(2500);
  assert({
    given:
      'a takeover, the taker reloading, and the displaced holder’s late heartbeat landing after its next document starts',
    should: 'let the next document keep the takeover and own the Round',
    actual: owned,
    expected: [true],
  });
  holder.stop();
  next.stop();
});

test('a reload keeps the takeover’s own time, so the displaced holder’s later press still takes the Round', () => {
  const host = world();
  const owned: boolean[] = [];
  const holder = host.tab('first', () => undefined);
  const successor = { id: null as string | null };
  const taker = host.tab('second', () => undefined, successor);
  taker.takeOver();
  holder.stop(false);
  host.tick(2000);
  taker.handOff();
  const next = host.tab('second-next', (value) => owned.push(value), successor);
  host.tick(1000);
  host.storage.setItem(
    resumeOwnershipKey('actor', 'round'),
    JSON.stringify({ owner: 'first', claimedAtMs: 13_000 }),
  );
  host.event();
  assert({
    given:
      'a takeover at 10 s, the taker reloading at 12 s, and the displaced holder taking over again at 13 s',
    should:
      'step the next document down, since the late-write window runs from the takeover, not the reload',
    actual: owned,
    expected: [true, false],
  });
  next.stop();
});

test('a holder whose leave never navigated takes its claim back', () => {
  const host = world();
  const owned: boolean[] = [];
  const holder = host.tab('holder', (value) => owned.push(value));
  markClaimLeft({ storage: host.storage, ...leaving, tabId: 'holder' });
  host.tick(2500);
  const flagged = JSON.parse(
    host.storage.getItem('daisy:resume-owner:actor:round')!,
  );
  host.tick(6000);
  assert({
    given: 'a leave that opened a new tab and left this one here',
    should: 'keep the flag while fresh, then reclaim with no step-down',
    actual: [
      flagged.left,
      JSON.parse(host.storage.getItem('daisy:resume-owner:actor:round')!).left,
      owned,
    ],
    expected: [true, undefined, [true]],
  });
  holder.stop();
});

test('normal close releases ownership for a deferred tab, without an event', () => {
  const host = world();
  const first = host.tab('first', () => undefined);
  let owns = false;
  const second = host.tab('second', (value) => {
    owns = value;
  });
  first.stop();
  host.tick(2500);
  assert({
    given: 'owner close and no cross-tab event',
    should: 'wake the deferred lifetime on its timer',
    actual: owns,
    expected: true,
  });
  second.stop();
});

test('a reloading owner keeps its claim for its own next document, ahead of a deferred tab', () => {
  const host = world();
  const session = { id: null as string | null };
  const before = host.tab('document-1', () => undefined, session);
  let deferredOwns: boolean | null = null;
  const deferred = host.tab('other-tab', (value) => {
    deferredOwns = value;
  });
  before.handOff();
  host.event();
  host.tick(100);
  const whileNavigating = deferredOwns;
  let reloadedOwns: boolean | null = null;
  const reloaded = host.tab(
    'document-2',
    (value) => {
      reloadedOwns = value;
    },
    session,
  );
  host.event();
  assert({
    given: 'an owner reloading while another tab waits',
    should:
      'leave the waiting tab deferred and give the reloaded document the claim',
    actual: {
      whileNavigating,
      reloadedOwns,
      deferredOwns,
      heirCleared: session.id,
    },
    expected: {
      whileNavigating: false,
      reloadedOwns: true,
      deferredOwns: false,
      heirCleared: null,
    },
  });
  reloaded.stop();
  deferred.stop();
});

test('a handed-off tab that never returns frees the claim by expiry', () => {
  const host = world();
  const gone = host.tab('closing', () => undefined, { id: null });
  let owns = false;
  const waiting = host.tab('waiting', (value) => {
    owns = value;
  });
  gone.handOff();
  host.tick(5000);
  assert({
    given: 'an owner document that left and no successor',
    should: 'wake the waiting tab at bounded expiry',
    actual: owns,
    expected: true,
  });
  waiting.stop();
});

test('a stale heir mark never overrides another tab that took over', () => {
  const host = world();
  const session = { id: null as string | null };
  const first = host.tab('document-1', () => undefined, session);
  const other = host.tab('other', () => undefined);
  first.handOff();
  other.takeOver();
  let returned: boolean | null = null;
  const successor = host.tab(
    'document-2',
    (value) => {
      returned = value;
    },
    session,
  );
  assert({
    given: 'a tab that explicitly took over before the old owner returned',
    should: 'keep the explicit takeover',
    actual: returned,
    expected: false,
  });
  successor.stop();
  other.stop();
});
