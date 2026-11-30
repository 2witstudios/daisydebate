import Link from 'next/link';
import type { BusinessOverview } from '@daisy/protocol/business-overview';
import {
  clubLabels,
  experienceLabels,
  interestLabels,
  reasonLabels,
  supportLabels,
  topicLabels,
  usageLabels,
} from '../../features/business/labels';
import {
  businessSignals,
  type BusinessSignal,
} from '../../features/business/signals';
import {
  countText,
  durationText,
  funnelOf,
  moneyText,
  weekText,
  whenText,
} from '../../features/business/view';
import {
  BarList,
  CompareTable,
  Funnel,
  Ratio,
  Section,
  Stat,
  WeekBars,
} from './parts';

const toneWords: Readonly<Record<BusinessSignal['tone'], string>> = {
  act: 'Act',
  watch: 'Watch',
  good: 'Going well',
};

function Signals({ signals }: { readonly signals: readonly BusinessSignal[] }) {
  if (signals.length === 0)
    return (
      <p className="signal-none" data-testid="business-signals">
        Nothing in this window is waiting on a decision.
      </p>
    );
  return (
    <ul className="signals" data-testid="business-signals">
      {signals.map((signal) => (
        <li key={signal.title} className={`signal signal-${signal.tone}`}>
          <span className="signal-tone">{toneWords[signal.tone]}</span>
          <div>
            <p className="signal-title">{signal.title}</p>
            <p className="signal-detail">{signal.detail}</p>
          </div>
          {signal.href ? (
            <Link href={signal.href} className="signal-link">
              Open
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function WeeksTable({ weeks }: Pick<BusinessOverview, 'weeks'>) {
  return (
    <details className="business-table">
      <summary>Show the weekly numbers</summary>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Week of</th>
              <th className="numeric">Sign-ups</th>
              <th className="numeric">Debaters</th>
              <th className="numeric">Spectators</th>
              <th className="numeric">Rounds completed</th>
              <th className="numeric">Rounds abandoned</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, index) => (
              <tr key={week.weekStart}>
                <th scope="row">
                  {weekText(week.weekStart)}
                  {index === weeks.length - 1 ? ' (so far)' : ''}
                </th>
                <td className="numeric">{countText(week.signups)}</td>
                <td className="numeric">{countText(week.activeDebaters)}</td>
                <td className="numeric">{countText(week.spectators)}</td>
                <td className="numeric">{countText(week.roundsCompleted)}</td>
                <td className="numeric">{countText(week.roundsAbandoned)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The whole overview, top to bottom: decisions, headline, then each area. */
export function Overview({
  overview,
}: {
  readonly overview: BusinessOverview;
}) {
  const {
    window,
    accounts,
    beta,
    activation,
    invitations,
    weeks,
    people,
    rounds,
    revenue,
    freeTrial,
    features,
    demand,
    trust,
  } = overview;
  /** Every started Round that ended: a result, left by its debaters, or ended by the platform. */
  const ended =
    rounds.completed.current +
    rounds.abandoned.current +
    rounds.platformEnded.current;
  const subscribers = revenue.premium.active + revenue.club.active;
  const featureRows = [
    ...features.usage.map((row) => ({
      label: usageLabels[row.kind],
      compared: row.reservations,
    })),
    {
      label: 'Recordings made that are ready to watch',
      compared: features.recordingsReady,
    },
    { label: 'Challenges accepted', compared: features.challengesAccepted },
    { label: 'Friendships made', compared: features.friendships },
    { label: 'Debaters followed', compared: features.follows },
    { label: 'Audience reactions', compared: features.reactions },
  ];
  return (
    <>
      <section aria-label="What needs a decision" className="business-signals">
        <h2>What needs a decision</h2>
        <Signals signals={businessSignals(overview)} />
      </section>

      <section aria-label="Headline" className="stat-grid stat-grid-headline">
        <Stat
          size="headline"
          label="New accounts"
          compared={accounts.signedUp}
          note={`${countText(accounts.total)} accounts in all`}
        />
        <Stat
          size="headline"
          label="Members who debated"
          compared={people.debaters}
          note="Seated in a Round that started"
        />
        <Stat
          size="headline"
          label="Rounds completed"
          compared={rounds.completed}
          note={
            ended === 0
              ? 'No Rounds ended'
              : `${countText(rounds.abandoned.current)} more were abandoned`
          }
        />
        <Stat
          size="headline"
          label="Monthly recurring revenue"
          value={moneyText(revenue.mrrMinor)}
          note={`${countText(subscribers)} paying ${subscribers === 1 ? 'subscription' : 'subscriptions'} today`}
        />
      </section>

      <Section
        title="Launch"
        reading="At launch Daisy grows through invitations. These follow a new member from the invitation to a first Round, the free trial and Premium. Invitations and the trial count the members who started in this window, and what they have done by now."
      >
        <div className="stat-grid" data-testid="business-launch">
          <Stat label="Sign-ups" compared={accounts.signedUp} />
          <Stat label="Invitations sent" compared={invitations.sent} />
          <Ratio
            label="Invitations accepted"
            part={invitations.accepted.current}
            whole={invitations.sent.current}
            wholeLabel="sent in this window"
          />
          <Ratio
            label="Invited who reached a Round"
            part={invitations.reachedFirstRound.current}
            whole={invitations.accepted.current}
            wholeLabel="who accepted"
          />
          <Stat
            label="First Rounds"
            compared={people.firstRound}
            note="Members in their first Round"
          />
          <Stat label="Started the free trial" compared={freeTrial.members} />
          <Ratio
            label="Trial members who bought Premium"
            part={freeTrial.subscribed.current}
            whole={freeTrial.members.current}
            wholeLabel="who started the trial"
          />
          <Stat label="Premium bought" compared={revenue.premiumStarted} />
        </div>
        <h3>Free trial used</h3>
        <CompareTable
          heading="Trial"
          rows={freeTrial.usage.map((row) => ({
            label: usageLabels[row.kind],
            compared: row.used,
          }))}
        />
      </Section>

      <Section
        title="From sign-up to a second Round"
        reading={`Of the ${countText(activation.signedUp)} accounts created in this window, how many reached each step by now. The longest gap is where new members are being lost.`}
      >
        <div className="split">
          <Funnel steps={funnelOf(activation)} />
          <div className="stat-grid stat-grid-side">
            <Stat
              label="Waiting for beta approval"
              value={countText(beta.pending)}
              note={
                beta.oldestPendingAt
                  ? `Oldest request ${whenText(beta.oldestPendingAt)} UTC`
                  : 'Nobody is waiting'
              }
            />
            <Stat
              label="Median wait for a decision"
              value={durationText(beta.medianDecisionHours)}
              note="Requests decided in this window"
            />
            <Stat label="Approved" compared={beta.approved} />
            <Stat label="Finished onboarding" compared={accounts.onboarded} />
          </div>
        </div>
      </Section>

      <Section
        title="Twelve weeks"
        reading="Weeks run Monday to Sunday, UTC. The hollow bar is the week in progress, so read the trend from the solid ones."
      >
        <div className="week-grid">
          <WeekBars
            title="Sign-ups"
            weeks={weeks}
            measure={(week) => week.signups}
          />
          <WeekBars
            title="Members who debated"
            weeks={weeks}
            measure={(week) => week.activeDebaters}
          />
          <WeekBars
            title="Members who watched"
            weeks={weeks}
            measure={(week) => week.spectators}
          />
          <WeekBars
            title="Rounds completed"
            weeks={weeks}
            measure={(week) => week.roundsCompleted}
          />
        </div>
        <WeeksTable weeks={weeks} />
      </Section>

      <Section
        title="Who is active, and who comes back"
        reading="Distinct members, bots excluded. Coming back is the clearest sign the product is worth returning to."
      >
        <div className="stat-grid">
          <Stat label="Debated" compared={people.debaters} />
          <Stat label="Judged" compared={people.judges} />
          <Stat label="Watched" compared={people.spectators} />
          <Ratio
            label="Debaters who came back"
            part={people.returning.returned}
            whole={people.returning.previousDebaters}
            wholeLabel="who debated in the window before"
          />
        </div>
      </Section>

      <Section
        title="Rounds"
        reading="Whether a debate that starts reaches a result, and what kind of debate people choose."
      >
        <div className="stat-grid">
          <Stat label="Started" compared={rounds.started} />
          <Ratio
            label="Reached a result"
            part={rounds.completed.current}
            whole={ended}
            wholeLabel="Rounds that ended"
          />
          <Stat
            label="Abandoned"
            compared={rounds.abandoned}
            better="down"
            note="Left by the debaters after the start"
          />
          <Stat
            label="Ended by the platform"
            compared={rounds.platformEnded}
            better="down"
            note={`${countText(rounds.incidents.current)} ${rounds.incidents.current === 1 ? 'incident' : 'incidents'}`}
          />
          <Stat label="Ranked" compared={rounds.ranked} better="neither" />
          <Stat label="Casual" compared={rounds.casual} better="neither" />
          <Stat
            label="With a bot seated"
            compared={rounds.withBot}
            better="neither"
          />
          <Stat
            label="Median length"
            value={
              rounds.medianMinutes === null
                ? '—'
                : `${Math.round(rounds.medianMinutes)} min`
            }
            note="Completed Rounds, start to end"
          />
        </div>
        <div className="split split-even">
          <div>
            <h3>Formats played</h3>
            <BarList
              unit="Rounds"
              empty="No Rounds were completed in this window."
              rows={rounds.formats.map((format) => ({
                label: format.name,
                value: format.completed,
              }))}
            />
          </div>
          <div>
            <h3>Rooms that became Rounds</h3>
            <div className="stat-grid stat-grid-side">
              <Stat label="Rooms created" compared={rounds.rooms.created} />
              <Ratio
                label="Started a Round"
                part={rounds.rooms.started}
                whole={rounds.rooms.created.current}
                wholeLabel="new Rooms"
              />
              <Ratio
                label="Closed without one"
                part={rounds.rooms.closedUnstarted}
                whole={rounds.rooms.created.current}
                wholeLabel="new Rooms"
              />
            </div>
          </div>
        </div>
      </Section>

      <Section
        title="Revenue"
        reading="Subscriptions as they stand today, then money movement in the window. Amounts are US dollars."
      >
        <div className="stat-grid">
          <Stat
            label="Premium subscribers"
            value={countText(revenue.premium.active)}
            note={`${countText(revenue.premium.renewalOff)} not renewing · ${countText(revenue.premium.pastDue)} past due`}
          />
          <Stat
            label="Club plans"
            value={countText(revenue.club.active)}
            note={`${countText(revenue.club.seats)} seats · ${countText(revenue.club.renewalOff)} not renewing · ${countText(revenue.club.pastDue)} past due`}
          />
          <Stat label="Premium bought" compared={revenue.premiumStarted} />
          <Stat label="Club plans bought" compared={revenue.clubStarted} />
          <Ratio
            label="Checkouts completed"
            part={revenue.checkoutsCompleted.current}
            whole={revenue.checkoutsStarted.current}
            wholeLabel="checkouts opened"
          />
          <Stat
            label="Tournament hosting sold"
            compared={revenue.hostingPaidMinor}
            format={moneyText}
            note={`${countText(revenue.hostingPaid.current)} ${revenue.hostingPaid.current === 1 ? 'event' : 'events'} upgraded`}
          />
          <Stat
            label="Refunded"
            compared={revenue.refundedMinor}
            format={moneyText}
            better="down"
            note={`${countText(revenue.refunds.current)} ${revenue.refunds.current === 1 ? 'refund' : 'refunds'}`}
          />
        </div>
      </Section>

      <Section
        title="What gets used"
        reading="Each feature's use in this window against the one before. A feature nobody touches is a candidate to fix, explain or stop building."
      >
        <CompareTable heading="Feature" rows={featureRows} />
      </Section>

      <Section
        title="What people came for"
        reading={`What the ${countText(demand.answered)} members who answered onboarding said, across all time. Build toward the tall bars.`}
      >
        <div className="demand-grid">
          <div>
            <h3>They want to</h3>
            <BarList
              unit="accounts"
              empty="No onboarding answers yet."
              rows={demand.interests.map((row) => ({
                label: interestLabels[row.choice],
                value: row.accounts,
              }))}
            />
          </div>
          <div>
            <h3>Experience</h3>
            <BarList
              unit="accounts"
              empty="No onboarding answers yet."
              rows={demand.experience.map((row) => ({
                label: experienceLabels[row.choice],
                value: row.accounts,
              }))}
            />
          </div>
          <div>
            <h3>Club</h3>
            <BarList
              unit="accounts"
              empty="No onboarding answers yet."
              rows={demand.club.map((row) => ({
                label: clubLabels[row.choice],
                value: row.accounts,
              }))}
            />
          </div>
          <div>
            <h3>Topics</h3>
            <BarList
              unit="accounts"
              empty="No onboarding answers yet."
              rows={[...demand.topics]
                .sort((a, b) => b.accounts - a.accounts)
                .map((row) => ({
                  label: topicLabels[row.choice],
                  value: row.accounts,
                }))}
            />
          </div>
        </div>
        <h3>What they wrote in about</h3>
        <CompareTable
          heading="Inbound"
          rows={[
            { label: 'League requests', compared: demand.leagueRequests },
            ...demand.support.map((row) => ({
              label: `Support: ${supportLabels[row.topic].toLowerCase()}`,
              compared: row.messages,
              better:
                row.topic === 'problem' || row.topic === 'safety'
                  ? ('down' as const)
                  : ('neither' as const),
            })),
          ]}
        />
      </Section>

      <Section
        title="Trust and safety"
        reading="Reports members filed about each other, and how fast they are closed."
      >
        <div className="stat-grid">
          <Stat
            label="Open now"
            value={countText(trust.openNow)}
            note={
              trust.oldestOpenAt
                ? `Oldest filed ${whenText(trust.oldestOpenAt)} UTC`
                : 'The queue is empty'
            }
          />
          <Stat label="Filed" compared={trust.opened} better="down" />
          <Stat label="Closed" compared={trust.closed} better="neither" />
          <Stat
            label="Median time to close"
            value={durationText(trust.medianCloseHours)}
            note="Reports closed in this window"
          />
        </div>
        <h3>Reasons filed</h3>
        <BarList
          unit="reports"
          empty="No reports were filed in this window."
          rows={trust.reasons.map((row) => ({
            label: reasonLabels[row.reason],
            value: row.reports,
          }))}
        />
      </Section>

      <p className="business-foot muted">
        Counts cover every account, not only those who accepted analytics.
        Nothing here names a member. “Before” is the {window.days} days ending{' '}
        {whenText(window.from)} UTC. Where the earlier window held fewer than
        five, the change is a difference, not a percentage. Definitions:
        docs/operations/business-overview.md.
      </p>
    </>
  );
}
