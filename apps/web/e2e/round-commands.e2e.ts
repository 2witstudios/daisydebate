import {
  closeSettledLaunchContexts,
  controlLaunch,
} from './support/room-launch-settled';
import {
  benchQuestionsChoice,
  pointsOfInformationChoice,
  raisedHandsChoice,
} from './support/human-round-selection';
import {
  MEDIA_POLL,
  expectConnected,
  grantMedia,
  grantedDebaters,
  readMediaState,
} from './support/round-media';
import { createRoomLaunchAccounts } from './support/room-launch-accounts';
import {
  createHumanBallotRound,
  currentRoundForfeit,
  openSequence,
  postRoundCommand,
  readBallotRound,
} from './support/human-ballot-round';
import {
  britishParliamentarySeats,
  createBritishParliamentaryRound,
  endEverySpeech,
} from './support/british-parliamentary-round';
import {
  affirmativeSide,
  isJudgeSeat,
  negativeSide,
  sameSeat,
  sideOfSeat,
  type SeatRef,
} from '@daisy/protocol/seats';
import { isNamedSeat, roundViewSchema } from '@daisy/protocol/round-view';
import { roomViewSchema } from '@daisy/protocol/room-read';
import { winnerOutcome } from '@daisy/protocol/round-outcome';
import { origin } from './support/accounts';
import { expect, test } from './support/live-room-documents';
import { openPage } from './support/fixtures';
import { assertNoSeriousFindings } from './support/axe';
import {
  expectSaid,
  listenToRoomVoice,
  pressByKeyboard,
} from './support/round-voice';
test.use({ roundCommands: true });

test('prep, a speech and a bot’s cross-examination run from a second page and keep canonical state on reload (INTX-2, INTX-8, INTX-9)', async ({
  liveRoom,
}) => {
  // The clock plays a 30s countdown and cross-examination before the negative speaks.
  test.setTimeout(240_000);
  const { page, roundId } = liveRoom;
  await listenToRoomVoice(page);
  const formPage = await openPage(page.context(), 'Round commands');
  try {
    const path = `/rounds/${roundId}/room`;
    const read = () => readBallotRound(page.request, roundId);
    await formPage.goto(path);
    expect((await read()).status).toBe('active');
    // In the countdown before the constructive, prep is taken now, not called ahead.
    await formPage
      .getByRole('button', { name: 'Take prep time', exact: true })
      .click();
    await expect(
      formPage.getByRole('button', {
        name: 'Start affirmative constructive',
        exact: true,
      }),
    ).toBeVisible();
    expect((await read()).checkpoint?.prep).toMatchObject({
      phase: 'running',
      side: affirmativeSide,
    });
    // LAUNCH-12.1: the room in prep.
    await assertNoSeriousFindings(formPage);
    await formPage
      .getByRole('button', {
        name: 'Start affirmative constructive',
        exact: true,
      })
      .click();
    // The clock starts one microphone lead after prep ends.
    await expect(
      page.getByRole('button', { name: 'End speech', exact: true }),
    ).toBeEnabled({ timeout: 15_000 });
    const speaking = await read();
    expect(speaking.checkpoint?.prep.phase).not.toBe('running');
    // LAUNCH-12.1, LAUNCH-12.2: the seat's own speech, said once it opened.
    await expectSaid(page, 'Your speech:');
    await assertNoSeriousFindings(page);
    // No bot offers a point of information, and the speaker never offers one.
    await expect(
      page.getByRole('button', { name: 'Offer POI', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'End speech', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Confirm end speech', exact: true }),
    ).toBeVisible();
    expect((await read()).version).toBe(speaking.version);
    // The media session must outlive the phase change: the same nodes stay.
    await page
      .locator('[data-room-media="grid"]')
      .evaluate((grid) => Reflect.set(window, '__roomMediaGrid', grid));
    await page
      .getByRole('button', { name: 'Confirm end speech', exact: true })
      .click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Done.' }),
    ).toBeVisible();
    expect(
      await page
        .locator('[data-room-media="grid"]')
        .evaluate((grid) => Reflect.get(window, '__roomMediaGrid') === grid),
    ).toBe(true);
    await expect(page.getByRole('region', { name: 'Attendance' })).toHaveCount(
      0,
    );
    await expect(page.getByText(/^Attendance /)).toHaveCount(0);
    // A full read lane refuses unrun work; it cannot retract the accepted yield.
    await controlLaunch('refuse-round-reads');
    try {
      const refused = await page.request.get(`/api/rounds/${roundId}`);
      expect(refused.status()).toBe(503);
      expect(refused.headers()['retry-after']).toBe('1');
    } finally {
      await controlLaunch('allow-round-reads');
    }
    const yielded = await read();
    expect(yielded.version).toBeGreaterThan(speaking.version);
    expect(
      yielded.segments.find((s) => s.rulesSegmentKey === 'AC')?.endedAt,
    ).toEqual(expect.any(String));
    const prepAfterSpeech = yielded.checkpoint?.prep_consumed_ms;
    // The bot negative asks in CX1, and a bot cannot end it, so the person
    // answering may. It opens on a maintenance tick that advances the version:
    // post only once the form carries the canonical version.
    const endCrossEx = formPage.getByRole('button', {
      name: 'End cross-examination',
      exact: true,
    });
    await expect(async () => {
      const opened = await read();
      const crossEx = opened.segments.find(
        (segment) => segment.rulesSegmentKey === 'CX1',
      );
      expect(crossEx?.startedAt).toEqual(expect.any(String));
      expect(crossEx?.endedAt).toBeNull();
      await formPage.reload();
      await expect(endCrossEx).toBeEnabled();
      await expect(
        formPage
          .locator('form', { has: endCrossEx })
          .locator('input[name="expectedVersion"]'),
      ).toHaveValue(String(opened.version));
    }).toPass({ timeout: 45_000 });
    // LAUNCH-12.1, LAUNCH-12.2: cross-examination, said on the page that
    // followed it live, and scanned on the page that answers.
    // The stage itself, not the countdown's "…is about to start".
    await expectSaid(
      page,
      /^Cross-examination of the affirmative: .+ asks the questions\./,
    );
    await assertNoSeriousFindings(formPage);
    await endCrossEx.click();
    await formPage
      .getByRole('button', {
        name: 'Confirm end cross-examination',
        exact: true,
      })
      .click();
    await expect
      .poll(
        async () =>
          (await read()).segments.find((s) => s.rulesSegmentKey === 'CX1')
            ?.endedAt ?? null,
      )
      .not.toBeNull();
    // Ending cross-examination early returns no time to prep (INTX-8).
    expect((await read()).checkpoint?.prep_consumed_ms).toEqual(
      prepAfterSpeech,
    );
    // The negative is a bot, so its speech takes no point of information.
    await expect(async () => {
      const opened = await read();
      expect(
        opened.segments.find((s) => s.rulesSegmentKey === 'NC')?.startedAt,
      ).toEqual(expect.any(String));
      await formPage.reload();
      await expect(
        formPage.getByRole('button', { name: 'Forfeit round', exact: true }),
      ).toBeEnabled();
      await expect(
        formPage.getByRole('button', { name: 'Offer POI', exact: true }),
      ).toHaveCount(0);
    }).toPass({ timeout: 60_000 });
    await page.reload();
    await formPage
      .getByRole('button', { name: 'Forfeit round', exact: true })
      .click();
    await formPage
      .getByRole('button', { name: 'Confirm forfeit round', exact: true })
      .click();
    await expect(formPage).toHaveURL(`/rounds/${roundId}`);
    const final = await read();
    expect(final.status).toBe('completed');
    expect(final.outcome).toEqual(winnerOutcome(negativeSide));
    // LAUNCH-12.1: the result a forfeit leaves.
    await assertNoSeriousFindings(formPage);
    expect(new URL(formPage.url()).search).toBe('');
  } finally {
    await formPage.close();
  }
});

test('the mounted private capture boundary rejects GET, oversized bodies and invalid UTF-8 before storage', async ({
  request,
}) => {
  const path = `/api/internal/media/${'r'.repeat(24)}/capture/read`;
  expect((await request.get(path)).status()).toBe(405);
  const oversized = await request.post(path, {
    data: Buffer.alloc(128 * 1024 + 1, 120),
    headers: { 'content-type': 'application/json' },
  });
  expect(oversized.status()).toBe(413);
  expect(await oversized.json()).toMatchObject({
    error: { code: 'PAYLOAD_TOO_LARGE' },
  });
  const invalidUtf8 = await request.post(path, {
    data: Buffer.from([0xff]),
    headers: { 'content-type': 'application/json' },
  });
  expect(invalidUtf8.status()).toBe(400);
  expect(await invalidUtf8.json()).toMatchObject({
    error: { code: 'VALIDATION' },
  });
});

test('a fresh Room creates a new cast after an actual result', async ({
  browser,
}) => {
  const accounts = await createRoomLaunchAccounts(browser, 4);
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const host = accounts.members[0]!.context;
    const live = await createHumanBallotRound(accounts.members);
    // Maintenance can open the first speech before the Launch receipt is read.
    await expect
      .poll(async () =>
        (await readBallotRound(host.request, live.id)).segments.some(
          (segment) => segment.type === 'speech' && segment.endedAt === null,
        ),
      )
      .toBe(true);
    const seat = live.participants
      .filter(isNamedSeat)
      .find((p) => sideOfSeat(p.seat) === affirmativeSide)!;
    const ended = await currentRoundForfeit(host.request, live.id, seat.id);
    context = await browser.newContext({
      baseURL: origin,
      ignoreHTTPSErrors: true,
      storageState: await host.storageState(),
    });
    const page = await openPage(context, 'fresh Room after durable result');
    await page.goto(`/rooms/${live.roomId}`);
    await page
      .getByRole('link', { name: 'Create a new room', exact: true })
      .click();
    await expect(page).toHaveURL(`/rooms/${live.roomId}/rematch`);
    await expect(
      page.getByRole('heading', { name: 'Create a new room', exact: true }),
    ).toBeVisible();
    const form = page.getByRole('form', {
      name: 'Create a room',
      exact: true,
    });
    await expect(form.getByLabel('Room name', { exact: true })).toHaveValue('');
    await expect(
      form.locator('[name="format"][value="freestyle"]'),
    ).toBeChecked();
    await expect(
      form.getByRole('combobox', { name: 'Resolution', exact: true }),
    ).toHaveValue('strike');
    await form
      .getByLabel('Room name', { exact: true })
      .fill('A genuinely fresh Room');
    await form
      .getByRole('combobox', { name: 'Resolution', exact: true })
      .selectOption('custom');
    await form
      .getByLabel('Custom resolution', { exact: true })
      .fill('Libraries should remain public');
    await form
      .getByRole('button', { name: 'Create room', exact: true })
      .click();
    await expect(page).toHaveURL(/\/rooms\/[a-z0-9]+$/);
    const newId = new URL(page.url()).pathname.split('/').at(-1)!;
    expect(newId).not.toBe(live.roomId);
    const freshResponse = await context.request.get(`/api/rooms/${newId}`);
    expect(freshResponse.status()).toBe(200);
    const fresh = roomViewSchema.parse(await freshResponse.json());
    expect([
      fresh.participants.length,
      fresh.readiness.readyActorIds.length,
      fresh.roundRef,
    ]).toEqual([0, 0, null]);
    const oldResponse = await host.request.get(`/api/rounds/${live.id}`);
    expect(roundViewSchema.parse(await oldResponse.json())).toEqual(ended);
  } finally {
    await context?.close();
    await accounts.closeContexts();
  }
});

test('a point of information is offered and declined, lapses, then is accepted and returns the floor by itself (INTX-14, INTX-18)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const accounts = await createRoomLaunchAccounts(browser, 2);
  try {
    const { round, speaker, listener } = await grantedDebaters(
      accounts.members,
      pointsOfInformationChoice,
    );
    const read = () => readBallotRound(speaker.context.request, round.id);
    const phase = async () => (await read()).checkpoint?.interjection.phase;
    const [affirmative, negative] = await Promise.all(
      [
        [speaker, 'POI speaker'],
        [listener, 'POI offerer'],
      ].map(async ([member, label]) => {
        const page = await openPage(
          (member as typeof speaker).context,
          label as string,
        );
        await listenToRoomVoice(page);
        await page.goto(`/rounds/${round.id}/room`);
        await expectConnected(page);
        return page;
      }),
    );
    const offer = negative!.getByRole('button', {
      name: 'Offer POI',
      exact: true,
    });
    const accept = affirmative!.getByRole('button', { name: /^Accept / });
    // Offers open 10 s into the constructive; the speaker is never offered one.
    await expect(offer).toBeEnabled({ timeout: 30_000 });
    await expect(
      affirmative!.getByRole('button', { name: 'Offer POI', exact: true }),
    ).toHaveCount(0);
    // LAUNCH-12.1: both seats' rooms with a speech running and points open,
    // the state the short-lived point states below sit inside.
    await assertNoSeriousFindings(affirmative!);
    await assertNoSeriousFindings(negative!);
    // LAUNCH-12.7, LAUNCH-12.3: offered and declined from the keyboard, and
    // each seat hears it once without its focus moving.
    await pressByKeyboard(offer);
    await expect(accept).toBeVisible();
    await expect(
      affirmative!
        .locator('[data-round-floor-notice]')
        .getByText('offers a point of information'),
    ).toBeVisible();
    await expectSaid(affirmative!, /^.+ offers a point of information\./);
    await expectSaid(negative!, 'Your point of information is waiting.');
    await pressByKeyboard(
      affirmative!.getByRole('button', { name: 'Decline', exact: true }),
    );
    await expect.poll(phase).toBe('none');
    // The offerer hears the decline, not only that points are open again.
    await expectSaid(negative!, 'Your point of information was not taken.');
    // An offer the speaker leaves unanswered sits down by itself after 5 s.
    await expect(offer).toBeEnabled();
    await offer.click();
    await expect.poll(phase).toBe('requested');
    await expect.poll(phase, { timeout: 20_000 }).toBe('none');
    await expect(accept).toHaveCount(0);
    // Accepted, both microphones are live; after 5 s the floor returns unasked.
    await expect(offer).toBeEnabled();
    await offer.click();
    await expect(accept).toBeVisible();
    await pressByKeyboard(accept);
    await expect.poll(phase).toBe('speaking');
    await expectSaid(
      negative!,
      'You have the floor for your point of information.',
    );
    await expectSaid(affirmative!, /^.+ has the point of information\./);
    const holder = (await read()).participants
      .filter(isNamedSeat)
      .find((p) => sideOfSeat(p.seat) === negativeSide)!;
    const accepted = await read();
    expect(accepted.checkpoint?.interjection).toMatchObject({
      phase: 'speaking',
      holder_participant_id: holder.id,
    });
    await expect(
      negative!.getByText('Your point of information', { exact: true }),
    ).toBeVisible();
    await expect(
      affirmative!.getByRole('button', { name: 'Resume speech', exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        async () => (await readMediaState(listener, round.id)).grants.publish,
      )
      .toContain('microphone');
    await expect.poll(phase, { timeout: 20_000 }).toBe('none');
    await expectSaid(affirmative!, 'The point of information is over.');
    await expectSaid(negative!, 'The point of information is over.');
    // The holder's microphone goes; the camera every debater keeps stays.
    await expect
      .poll(
        async () => (await readMediaState(listener, round.id)).grants.publish,
      )
      .not.toContain('microphone');
    expect((await readMediaState(speaker, round.id)).grants.publish).toContain(
      'microphone',
    );
    // The speech clock ran through every point: the constructive is still open.
    expect(
      (await read()).segments.find((s) => s.rulesSegmentKey === 'AC')?.endedAt,
    ).toBeNull();
    const own = accepted.participants
      .filter(isNamedSeat)
      .find((p) => sideOfSeat(p.seat) === affirmativeSide)!;
    await currentRoundForfeit(speaker.context.request, round.id, own.id);
  } finally {
    await closeSettledLaunchContexts(accounts);
  }
});

test('a judge on a moot bench asks from the judge room, is heard while asking, and says Done (INTJ-9, INTJ-14)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const accounts = await createRoomLaunchAccounts(browser, 4);
  try {
    const round = await createHumanBallotRound(
      accounts.members,
      2,
      0,
      benchQuestionsChoice,
    );
    // Every seat may capture: the judge publishes a camera on the bench.
    await grantMedia(accounts.members);
    const [speaker, , judge] = accounts.members;
    const read = () => readBallotRound(speaker!.context.request, round.id);
    const interjection = async () => (await read()).checkpoint?.interjection;
    const [speakerPage, judgePage] = await Promise.all(
      [
        [speaker!, 'Bench speaker'],
        [judge!, 'Bench judge'],
      ].map(async ([member, label]) => {
        const page = await openPage(
          (member as typeof speaker)!.context,
          label as string,
        );
        await page.goto(`/rounds/${round.id}/room`);
        return page;
      }),
    );
    await expectConnected(speakerPage!);
    // The bench grants at once: the judge's Ask is the only press it needs.
    const ask = judgePage!.getByRole('button', { name: 'Ask', exact: true });
    await expect(ask).toBeEnabled({ timeout: 30_000 });
    // Between questions a bench judge is seen, never heard.
    await expect
      .poll(async () => (await readMediaState(judge!, round.id)).grants)
      .toMatchObject({ publish: ['camera'], hidden: false });
    // The speaker's stage shows that judge, unnamed, its microphone closed.
    const seenBySpeaker = async () =>
      ((await readMediaState(speaker!, round.id)).seenJudges ?? []).map(
        (seen) => seen.microphone,
      );
    await expect.poll(seenBySpeaker).toContain(false);
    expect(await seenBySpeaker()).not.toContain(true);
    await ask.click();
    await expect
      .poll(async () => (await interjection())?.phase)
      .toBe('speaking');
    // Judges are anonymous to the speaker (DEC-98); the judge's own read names its seat.
    const asJudge = await readBallotRound(judge!.context.request, round.id);
    const ownJudgeSeat = asJudge.participants
      .filter(isNamedSeat)
      .find((p) => isJudgeSeat(p.seat));
    expect(await interjection()).toMatchObject({
      phase: 'speaking',
      kind: 'bench',
      holder_participant_id: ownJudgeSeat?.id,
    });
    const seats = (await read()).participants.filter(isNamedSeat);
    await expect
      .poll(async () => (await readMediaState(judge!, round.id)).grants.publish)
      .toContain('microphone');
    // The speaker's stage hears the asking judge.
    await expect.poll(seenBySpeaker).toContain(true);
    // The speaker reads the bench's words and may take the floor back.
    await expect(
      speakerPage!.getByRole('button', {
        name: 'Resume argument',
        exact: true,
      }),
    ).toBeVisible();
    await judgePage!.getByRole('button', { name: 'Done', exact: true }).click();
    await expect.poll(async () => (await interjection())?.phase).toBe('none');
    await expect
      .poll(async () => (await readMediaState(judge!, round.id)).grants.publish)
      .not.toContain('microphone');
    // The clock ran through the question: the constructive is still open.
    expect(
      (await read()).segments.find((s) => s.rulesSegmentKey === 'AC')?.endedAt,
    ).toBeNull();
    const own = seats.find((p) => sideOfSeat(p.seat) === affirmativeSide)!;
    await currentRoundForfeit(speaker!.context.request, round.id, own.id);
  } finally {
    await closeSettledLaunchContexts(accounts);
  }
});

test('a seated judge raises a hand, the moderator gives them the floor, and they are heard until they say Done (INTJ-10, ISSUE-1565)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const accounts = await createRoomLaunchAccounts(browser, 4);
  try {
    // Affirmative, Negative, one judge and the moderator; hands at Daisy's defaults.
    const round = await createHumanBallotRound(
      accounts.members,
      1,
      0,
      raisedHandsChoice,
    );
    await grantMedia(accounts.members);
    const [speaker, , judge, moderator] = accounts.members;
    const read = () => readBallotRound(speaker!.context.request, round.id);
    const interjection = async () => (await read()).checkpoint?.interjection;
    const judgeGrants = async () =>
      (await readMediaState(judge!, round.id)).grants;
    const [speakerPage, judgePage, moderatorPage] = await Promise.all(
      [
        [speaker!, 'Hand speaker'],
        [judge!, 'Hand judge'],
        [moderator!, 'Hand moderator'],
      ].map(async ([member, label]) => {
        const page = await openPage(
          (member as typeof speaker)!.context,
          label as string,
        );
        await page.goto(`/rounds/${round.id}/room`);
        return page;
      }),
    );
    await expectConnected(speakerPage!);
    const raise = judgePage!.getByRole('button', {
      name: 'Raise hand',
      exact: true,
    });
    await expect(raise).toBeEnabled({ timeout: 30_000 });
    // Until the floor is theirs, a judge is neither seen nor heard (DEC-98).
    await expect
      .poll(judgeGrants, MEDIA_POLL)
      .toMatchObject({ publish: [], hidden: true });
    await raise.click();
    // The moderator alone answers a hand; the speaker is offered no grant.
    const give = moderatorPage!.getByRole('button', {
      name: /^Give floor to /,
    });
    await expect(give).toBeVisible();
    await expect(
      judgePage!.getByRole('button', { name: 'Lower hand', exact: true }),
    ).toBeVisible();
    await expect(
      speakerPage!.getByRole('button', { name: /^Give floor to / }),
    ).toHaveCount(0);
    expect((await interjection())?.phase).toBe('requested');
    await give.click();
    await expect
      .poll(async () => (await interjection())?.phase)
      .toBe('speaking');
    // Judges are anonymous to the speaker (DEC-98); the judge's own read names its seat.
    const asJudge = await readBallotRound(judge!.context.request, round.id);
    const ownJudgeSeat = asJudge.participants
      .filter(isNamedSeat)
      .find((p) => isJudgeSeat(p.seat));
    expect(await interjection()).toMatchObject({
      phase: 'speaking',
      kind: 'hand',
      holder_participant_id: ownJudgeSeat?.id,
    });
    // Holding the floor, the judge is seen and heard, on the speaker's stage too.
    await expect
      .poll(async () => (await judgeGrants()).publish, MEDIA_POLL)
      .toContain('microphone');
    expect((await judgeGrants()).hidden).toBe(false);
    const seenBySpeaker = async () =>
      ((await readMediaState(speaker!, round.id)).seenJudges ?? []).map(
        (seen) => seen.microphone,
      );
    await expect.poll(seenBySpeaker, MEDIA_POLL).toContain(true);
    // Each seat reads the hand in its own words.
    const done = judgePage!.getByRole('button', { name: 'Done', exact: true });
    await expect(done).toBeVisible();
    for (const page of [speakerPage!, moderatorPage!])
      await expect(
        page.getByRole('button', { name: 'Take the floor back', exact: true }),
      ).toBeVisible();
    await done.click();
    await expect.poll(async () => (await interjection())?.phase).toBe('none');
    await expect
      .poll(judgeGrants, MEDIA_POLL)
      .toMatchObject({ publish: [], hidden: true });
    // The clock ran through the hand: the constructive is still open.
    const after = await read();
    expect(
      after.segments.find((s) => s.rulesSegmentKey === 'AC')?.endedAt,
    ).toBeNull();
    const own = after.participants
      .filter(isNamedSeat)
      .find((p) => sideOfSeat(p.seat) === affirmativeSide)!;
    await currentRoundForfeit(speaker!.context.request, round.id, own.id);
  } finally {
    await closeSettledLaunchContexts(accounts);
  }
});

test('in British Parliamentary only the other bench offers a point: the speaker’s own bench is offered none and refused (INTJ-6, INTJ-13, ISSUE-1565)', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const accounts = await createRoomLaunchAccounts(
    browser,
    britishParliamentarySeats.length,
  );
  try {
    const round = await createBritishParliamentaryRound(accounts.members);
    // The Prime Minister (Opening Government) speaks first. Their partner and
    // Closing Government, another team, sit on the government bench with
    // them; Opening Opposition sits on the other.
    const [primeMinister, partner, opposition, , closingGovernment] =
      accounts.members;
    const [, partnerSeat, oppositionSeat, , closingGovernmentSeat] =
      britishParliamentarySeats;
    const pageMembers = [primeMinister!, opposition!, closingGovernment!];
    await grantMedia(pageMembers);
    const read = () =>
      readBallotRound(primeMinister!.context.request, round.id);
    const seatId = async (seat: SeatRef) =>
      (await read()).participants
        .filter(isNamedSeat)
        .find((p) => sameSeat(p.seat, seat))!.id;
    const [speakerPage, otherBenchPage, sameBenchPage] = await Promise.all(
      pageMembers.map(async (member, index) => {
        const page = await openPage(
          member.context,
          ['BP speaker', 'BP other bench', 'BP same bench'][index]!,
        );
        await page.goto(`/rounds/${round.id}/room`);
        return page;
      }),
    );
    await expectConnected(speakerPage!);
    const offerOn = (page: typeof speakerPage) =>
      page!.getByRole('button', { name: 'Offer POI', exact: true });
    // Points open 10 s into the Prime Minister's speech, for the other bench.
    await expect(offerOn(otherBenchPage)).toBeEnabled({ timeout: 30_000 });
    // Loaded with that speech open, the government bench is offered no point.
    await sameBenchPage!.reload();
    await expectConnected(sameBenchPage!);
    await expect(offerOn(sameBenchPage)).toHaveCount(0);
    await expect(offerOn(speakerPage)).toHaveCount(0);
    // Sent anyway, by another team on the bench or by the speaker's partner,
    // the point is refused as illegal and writes nothing.
    for (const [member, seat] of [
      [closingGovernment!, closingGovernmentSeat!],
      [partner!, partnerSeat!],
    ] as const) {
      const participantId = await seatId(seat);
      await expect(async () => {
        const view = await read();
        const refused = await postRoundCommand(
          member.context.request,
          round.id,
          view.version,
          {
            type: 'request_floor',
            participantId,
            sequence: openSequence(view),
            kind: 'poi',
          },
        );
        expect([refused.status(), (await refused.json()).refusal]).toEqual([
          409,
          'illegal-command',
        ]);
      }).toPass({ timeout: 15_000 });
    }
    expect((await read()).checkpoint?.interjection.phase).toBe('none');
    // The other bench offers, and the speaker is asked to answer it.
    await offerOn(otherBenchPage).click();
    await expect(
      speakerPage!.getByRole('button', { name: /^Accept / }),
    ).toBeVisible();
    expect((await read()).checkpoint?.interjection).toMatchObject({
      phase: 'requested',
      requests: [
        { participant_id: await seatId(oppositionSeat!), kind: 'poi' },
      ],
    });
    await speakerPage!
      .getByRole('button', { name: 'Decline', exact: true })
      .click();
    await expect
      .poll(async () => (await read()).checkpoint?.interjection.phase)
      .toBe('none');
    // A four-team Round has no forfeit: every speaker ends their own speech.
    await endEverySpeech(accounts.members, round.id);
  } finally {
    await closeSettledLaunchContexts(accounts);
  }
});
