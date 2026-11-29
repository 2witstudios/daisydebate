import { createId } from '@paralleldrive/cuid2';
import { tournamentEventSettingsViewSchema } from '@daisy/protocol/lobby/resolved-settings-read';
import { settingValueSchemas } from '@daisy/protocol/setting-values';
import { tournamentEventSettingsPath } from '../../../../../../features/tab/tournament-event-settings-route';
import { resolvedEntry } from '../../../../../../features/tab/reads/resolved-settings';
import { JudgeObligationForm } from '../../../../../../ui/tab/host-entries/judge-obligation-form';
import { GET as settingsGET } from '../../../../../api/tab/tournament-event-settings/route';
import {
  entryDecisionAction,
  hostEntryAction,
  judgeObligationAction,
  registrationAction,
} from './actions';
import { inviteJudgeAction } from '../judges/actions';
import {
  registrationChoiceLabels,
  registrationChoices,
  registrationWords,
} from '../../../../../../features/tab/registration-form';
import { entryDecisionLabels } from '../../../../../../features/tab/entry-decision-form';
import { CommandControl } from '../../../../../../ui/tab/action-control/command-control';
import { HostEntryFields } from '../../../../../../ui/tab/host-entries/host-entry-fields';
import { JudgeInvitationFields } from '../../../../../../ui/tab/host-entries/judge-invitation-fields';
import {
  ListCard,
  ListHeading,
} from '../../../../../../ui/tab/list-card/list-card';
import { notFound } from 'next/navigation';
import { hostRosterViewSchema } from '@daisy/protocol/lobby/entry-read';
import { readOwnRoute } from '../../../../../../server/render-read';
import { commandAction, linkTo } from '../../../../../../features/tab/action';
import {
  hostEntriesOf,
  hostJudgesOf,
} from '../../../../../../features/tab/entries';

import { hostNavigationRail } from '../../../../../../features/tab/host-navigation';
import { hostRosterPath } from '../../../../../../features/tab/host-roster-route';
import {
  hostTiersReleased,
  requireTabRelease,
} from '../../../../../../features/tab/release';
import { hostingAccountViewSchema } from '@daisy/protocol/lobby/hosting-read';
import { hostingAccountPath } from '../../../../../../features/hosting-purchases/routes';
import { EntryLimitNotice } from '../../../../../../ui/hosting/hosting-panels';
import { GET as hostingGET } from '../../../../../api/tab/hosting/route';
import { hostRoutes } from '../../../../../../features/tab/routes';
import { HostEntries } from '../../../../../../ui/tab/host-entries/host-entries';
import { HostJudges } from '../../../../../../ui/tab/host-entries/host-judges';
import { GET } from '../../../../../api/tab/host-roster/route';
import { readStoredHostNavigation } from '../../../read-navigation';
export async function StoredRoster({
  handle,
  kind,
  eventId,
}: {
  readonly handle: string;
  readonly kind: 'entries' | 'judges';
  readonly eventId?: string | undefined;
}) {
  await requireTabRelease();
  const navigation = await readStoredHostNavigation('lobby', handle);
  if (!navigation) notFound();
  const view = await readOwnRoute(
    GET,
    hostRosterPath(navigation.id, eventId),
    hostRosterViewSchema,
  );
  if (!view) notFound();
  const rail = hostNavigationRail(navigation);
  const entriesHref = hostRoutes.entries(handle),
    judgesHref = hostRoutes.judges(handle);
  if (kind === 'judges') {
    const schools = [
      ...new Map(
        [...view.entries.groups, ...view.judges.groups].flatMap((group) =>
          group.responsible.kind === 'school'
            ? [[group.responsible.organizationId, group.responsible.name]]
            : [],
        ) as [string, string][],
      ),
    ].map(([id, name]) => ({ id, name }));
    return (
      <HostJudges
        rail={rail}
        judges={hostJudgesOf(view.judges)}
        entriesHref={entriesHref}
        judgesHref={judgesHref}
        invite={
          view.judges.capabilities.manageJudges ? (
            <ListCard label="Invite a judge">
              <ListHeading>Invite a judge</ListHeading>
              <div className="p-4">
                <CommandControl
                  action={commandAction(
                    'Invite judge',
                    {
                      lobbyId: navigation.id,
                      handle,
                      commandId: createId(),
                      schools: schools.map((school) => school.id),
                    },
                    true,
                  )}
                  bind={(command) => inviteJudgeAction.bind(null, command)}
                >
                  <JudgeInvitationFields schools={schools} />
                </CommandControl>
              </div>
            </ListCard>
          ) : null
        }
      />
    );
  }
  const events = view.judges.events;
  const current = events.find((e) => e.id === view.entries.eventId);
  const entries = hostEntriesOf(view.entries, {
    current: current?.name ?? 'No events',
    position: current
      ? `${events.findIndex((e) => e.id === current.id) + 1} of ${events.length}`
      : '',
    others: events
      .filter((e) => e.id !== current?.id)
      .map((e) =>
        linkTo(e.name, `${entriesHref}?event=${encodeURIComponent(e.id)}`),
      ),
  });
  const settings = view.entries.eventId
    ? await readOwnRoute(
        settingsGET,
        tournamentEventSettingsPath(
          navigation.id,
          view.entries.eventId,
          'entries',
        ),
        tournamentEventSettingsViewSchema,
      )
    : null;
  const obligation = settings
    ? resolvedEntry(settings, 'entry.judge_obligation')
    : null;
  const policy = obligation
    ? settingValueSchemas['entry.judge_obligation'].parse(obligation.value)
    : null;
  const manage = view.entries.capabilities.manageEntries;
  const { eventId: shownEventId, entriesVersion } = view.entries;
  const registrationEntry = settings
    ? resolvedEntry(settings, 'entry.registration')
    : null;
  const registration = registrationEntry
    ? settingValueSchemas['entry.registration'].parse(registrationEntry.value)
    : null;
  const divisionsEntry = settings
    ? resolvedEntry(settings, 'entry.divisions')
    : null;
  const divisions = divisionsEntry
    ? settingValueSchemas['entry.divisions']
        .parse(divisionsEntry.value)
        .items.map(({ key, label }) => ({ key, label }))
    : [];
  const decisions =
    manage && shownEventId && entriesVersion
      ? Object.fromEntries(
          view.entries.groups
            .flatMap((group) => group.entries)
            .filter((entry) => entry.status === 'pending')
            .map((entry) => [
              entry.id,
              <div key={entry.id} className="flex flex-wrap gap-2">
                {(['accept', 'decline'] as const).map((decision) => (
                  <CommandControl
                    key={decision}
                    action={commandAction(
                      `${entryDecisionLabels[decision]} ${entry.name}`,
                      {
                        lobbyId: navigation.id,
                        handle,
                        eventId: shownEventId,
                        entryId: entry.id,
                        entriesVersion,
                        commandId: createId(),
                        decision,
                      },
                      decision === 'accept',
                    )}
                    bind={(command) => entryDecisionAction.bind(null, command)}
                  >
                    {null}
                  </CommandControl>
                ))}
              </div>,
            ]),
        )
      : {};
  const hosting = (await hostTiersReleased())
    ? await readOwnRoute(
        hostingGET,
        hostingAccountPath(handle),
        hostingAccountViewSchema,
      )
    : null;
  return (
    <HostEntries
      rail={rail}
      notice={
        hosting ? (
          <EntryLimitNotice
            account={hosting}
            upgradeHref={hostRoutes.upgrade(handle)}
          />
        ) : null
      }
      decisions={decisions}
      registration={
        settings && registration && registrationEntry && shownEventId ? (
          <ListCard label="Registration">
            <ListHeading>Registration</ListHeading>
            <div className="flex flex-col gap-4 p-4">
              <p>{registrationWords(registration)}</p>
              {manage && registrationEntry.locked === null ? (
                <div className="flex flex-wrap gap-2">
                  {registrationChoices(registration).map((state) => (
                    <CommandControl
                      key={state}
                      action={commandAction(
                        registrationChoiceLabels[state],
                        {
                          eventId: shownEventId,
                          settingsVersion: settings.settingsVersion,
                          commandId: createId(),
                          handle,
                          state,
                        },
                        state === 'open',
                      )}
                      bind={(command) => registrationAction.bind(null, command)}
                    >
                      {null}
                    </CommandControl>
                  ))}
                </div>
              ) : registrationEntry.locked === null ? null : (
                <p className="text-sm text-ink-muted">
                  Registration is set above this event and cannot be changed
                  here.
                </p>
              )}
            </div>
          </ListCard>
        ) : null
      }
      enter={
        manage && shownEventId && entriesVersion ? (
          <ListCard label="Enter a debater">
            <ListHeading>Enter a debater</ListHeading>
            <div className="p-4">
              <CommandControl
                action={commandAction(
                  'Enter debater',
                  {
                    lobbyId: navigation.id,
                    handle,
                    eventId: shownEventId,
                    entriesVersion,
                    commandId: createId(),
                    divisions: divisions.map((division) => division.key),
                  },
                  true,
                )}
                bind={(command) => hostEntryAction.bind(null, command)}
              >
                <HostEntryFields divisions={divisions} />
              </CommandControl>
            </div>
          </ListCard>
        ) : null
      }
      entries={{
        ...entries,
        note:
          policy?.kind !== 'ratio'
            ? 'Judge obligations are unconfigured. Judge school groups show affiliation; they do not establish who furnished a judge.'
            : 'School obligations count accepted entries. Judges shown are accepted, eligible and cleared for this event; school groups show their affiliation.',
      }}
      obligationEditor={
        settings && obligation?.locked === null && view.entries.eventId ? (
          <JudgeObligationForm
            entries={
              policy?.kind === 'ratio' ? String(policy.entriesPerJudge) : ''
            }
            judges={
              policy?.kind === 'ratio' ? String(policy.judgesPerGroup) : ''
            }
            action={judgeObligationAction.bind(null, {
              eventId: view.entries.eventId,
              settingsVersion: settings.settingsVersion,
              commandId: createId(),
              handle,
            })}
          />
        ) : obligation ? (
          <p className="text-sm text-ink-muted">
            Judge obligations:{' '}
            {policy?.kind === 'ratio'
              ? `${policy.judgesPerGroup} judges per ${policy.entriesPerJudge} accepted entries`
              : 'unconfigured'}
            .{' '}
            {obligation.source.kind === 'catalogue'
              ? "Daisy's default"
              : 'name' in obligation.source
                ? `Set by ${obligation.source.name}`
                : ''}
            {obligation.locked === 'enforced' ? ' · Enforced' : ''}
          </p>
        ) : null
      }
      entriesHref={entriesHref}
      judgesHref={judgesHref}
    />
  );
}
