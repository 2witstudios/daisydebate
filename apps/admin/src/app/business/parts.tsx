import type { ReactNode } from 'react';
import type { BusinessWeek, Compared } from '@daisy/protocol/business-overview';
import {
  changeOf,
  countText,
  shareOf,
  weekText,
  type Change,
  type FunnelStep,
} from '../../features/business/view';

const arrows = { up: '↑', down: '↓', flat: '→' } as const;
const directionWords = { up: 'Up', down: 'Down', flat: 'Unchanged' } as const;

/** Nothing happened in either window: there is no change worth an arrow. */
const idle = ({ current, previous }: Compared) =>
  current === 0 && previous === 0;

/** How a measure moved: an arrow, the amount and what it is measured against. */
function ChangeMark({
  change,
  previous,
}: {
  readonly change: Change;
  /** The earlier window's value, where no column beside this already shows it. */
  readonly previous?: string;
}) {
  return (
    <p className={`stat-change change-${change.tone}`}>
      <span aria-hidden="true">{arrows[change.direction]}</span>
      <span className="visually-hidden">
        {directionWords[change.direction]}
      </span>{' '}
      {change.text}
      {previous === undefined ? null : (
        <span className="stat-previous"> · {previous} before</span>
      )}
    </p>
  );
}

/** One number with its name, and how it moved when it is compared. */
export function Stat({
  label,
  value,
  compared,
  better = 'up',
  format = countText,
  note,
  size = 'regular',
}: {
  readonly label: string;
  /** Shown instead of `compared.current` when the number is not a window count. */
  readonly value?: string;
  readonly compared?: Compared;
  readonly better?: 'up' | 'down' | 'neither';
  readonly format?: (value: number) => string;
  readonly note?: ReactNode;
  readonly size?: 'regular' | 'headline';
}) {
  return (
    <div className={`stat stat-${size}`}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">
        {value ?? (compared ? format(compared.current) : '—')}
      </p>
      {compared === undefined ? null : idle(compared) ? (
        <p className="stat-change change-idle">None in either window</p>
      ) : (
        <ChangeMark
          change={changeOf(compared, better)}
          previous={format(compared.previous)}
        />
      )}
      {note ? <p className="stat-note">{note}</p> : null}
    </div>
  );
}

export function Section({
  title,
  reading,
  children,
}: {
  readonly title: string;
  /** One sentence on what this section answers. */
  readonly reading: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="business-section" aria-label={title}>
      <div className="business-section-head">
        <h2>{title}</h2>
        <p className="muted">{reading}</p>
      </div>
      {children}
    </section>
  );
}

/** One bar on its track; the width is an SVG attribute, never inline style. */
function Bar({ percent }: { readonly percent: number }) {
  return (
    <svg className="bar-track" aria-hidden="true">
      {percent > 0 ? (
        <rect
          className="bar-fill"
          width={`${Math.max(1, Math.min(100, percent))}%`}
          height="100%"
          rx="4"
        />
      ) : null}
    </svg>
  );
}

/** Ranked horizontal bars: one hue, the value written beside each bar. */
export function BarList({
  rows,
  unit,
  empty,
}: {
  readonly rows: readonly { readonly label: string; readonly value: number }[];
  /** What a bar counts, for the share line: "accounts", "Rounds". */
  readonly unit: string;
  readonly empty: string;
}) {
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const largest = Math.max(...rows.map((row) => row.value), 0);
  if (total === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="bar-list">
      {rows.map((row) => (
        <li key={row.label}>
          <span className="bar-label">{row.label}</span>
          <Bar percent={(row.value / largest) * 100} />
          <span className="bar-value">
            {countText(row.value)}
            <span className="visually-hidden"> {unit}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The activation funnel: each step's reach of the cohort and its loss. */
export function Funnel({ steps }: { readonly steps: readonly FunnelStep[] }) {
  const cohort = steps[0]?.accounts ?? 0;
  if (cohort === 0)
    return <p className="muted">No accounts were created in this window.</p>;
  return (
    <ol className="funnel">
      {steps.map((step, index) => (
        <li key={step.key}>
          <span className="funnel-label">{step.label}</span>
          <Bar percent={step.ofCohort ?? 0} />
          <span className="funnel-value">
            <strong>{countText(step.accounts)}</strong>
            <span className="muted"> {step.ofCohort}%</span>
          </span>
          <span className="funnel-lost muted">
            {index === 0
              ? ''
              : step.lost === 0
                ? 'none lost'
                : `lost ${countText(step.lost)}`}
          </span>
        </li>
      ))}
    </ol>
  );
}

const CHART = { width: 264, height: 72, gap: 2 } as const;

/**
 * Twelve weeks of one measure as bars. The week still in progress is drawn
 * hollow, so a short bar there never reads as a fall.
 */
export function WeekBars({
  title,
  weeks,
  measure,
}: {
  readonly title: string;
  readonly weeks: readonly BusinessWeek[];
  readonly measure: (week: BusinessWeek) => number;
}) {
  const values = weeks.map(measure);
  const largest = Math.max(...values, 1);
  const bar = (CHART.width - CHART.gap * (weeks.length - 1)) / weeks.length;
  const lastWhole = values.at(-2) ?? 0;
  const beforeThat = values.at(-3) ?? 0;
  const change = changeOf(
    { current: lastWhole, previous: beforeThat },
    'neither',
  );
  const first = weeks[0];
  const last = weeks.at(-1);
  return (
    <figure className="week-chart">
      <figcaption>
        <span className="stat-label">{title}</span>
        <span className="week-chart-value">{countText(lastWhole)}</span>
        <span className="muted week-chart-note">
          last full week ·{' '}
          {change.direction === 'flat'
            ? 'same as the week before'
            : `${change.text} on the week before`}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${CHART.width} ${CHART.height}`}
        role="img"
        aria-label={`${title}, weekly, last ${weeks.length} weeks: ${values.join(', ')}`}
        preserveAspectRatio="none"
      >
        <line
          x1="0"
          x2={CHART.width}
          y1={CHART.height - 0.5}
          y2={CHART.height - 0.5}
          className="chart-baseline"
        />
        {weeks.map((week, index) => {
          const value = values[index] ?? 0;
          const height =
            value === 0
              ? 0
              : Math.max(3, (value / largest) * (CHART.height - 6));
          const current = index === weeks.length - 1;
          return (
            <rect
              key={week.weekStart}
              x={index * (bar + CHART.gap) + (current ? 0.75 : 0)}
              y={CHART.height - height - 1}
              width={bar - (current ? 1.5 : 0)}
              height={height}
              rx="2"
              className={current ? 'chart-bar chart-bar-open' : 'chart-bar'}
            >
              <title>
                {`Week of ${weekText(week.weekStart)}${current ? ' (so far)' : ''}: ${countText(value)}`}
              </title>
            </rect>
          );
        })}
      </svg>
      <p className="week-chart-axis muted" aria-hidden="true">
        <span>{first ? weekText(first.weekStart) : ''}</span>
        <span>{last ? `${weekText(last.weekStart)} (so far)` : ''}</span>
      </p>
    </figure>
  );
}

/** A two-part ratio as one line: "12 of 40 (30%)". */
export function Ratio({
  label,
  part,
  whole,
  wholeLabel,
}: {
  readonly label: string;
  readonly part: number;
  readonly whole: number;
  readonly wholeLabel: string;
}) {
  const share = shareOf(part, whole);
  return (
    <div className="stat stat-regular">
      <p className="stat-label">{label}</p>
      <p className="stat-value">{share === null ? '—' : `${share}%`}</p>
      <p className="stat-note">
        {countText(part)} of {countText(whole)} {wholeLabel}
      </p>
    </div>
  );
}

/** Measures side by side: this window, the one before, and the change. */
export function CompareTable({
  heading,
  rows,
}: {
  readonly heading: string;
  readonly rows: readonly {
    readonly label: string;
    readonly compared: Compared;
    readonly better?: 'up' | 'down' | 'neither';
  }[];
}) {
  return (
    <div className="table-wrap">
      <table className="compare-table">
        <thead>
          <tr>
            <th>{heading}</th>
            <th className="numeric">This window</th>
            <th className="numeric">Window before</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td className="numeric">{countText(row.compared.current)}</td>
              <td className="numeric muted">
                {countText(row.compared.previous)}
              </td>
              <td>
                {idle(row.compared) ? (
                  <span className="muted">—</span>
                ) : (
                  <ChangeMark change={changeOf(row.compared, row.better)} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
