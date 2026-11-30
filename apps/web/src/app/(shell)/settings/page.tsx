import type { Metadata } from 'next';
import { claimedUsername } from '@daisy/auth';
import type { SearchParams } from '../../../features/access/decision';
import { requireAccess } from '../../../features/access/page-access';
import { parseDataRightsQuery } from '../../../features/account/data-rights/notices';
import { requestIdentity } from '../../../lib/page-reads';
import {
  requestFamilyViewer,
  requestFamilyLobbyPermissions,
} from '../../../features/parental-controls/page-reads';
import { requestAnalytics } from '../../../features/analytics/page-reads';
import { requestAudienceSettings } from '../../../features/notifications/page-reads';
import {
  requestOnboardingAnswers,
  requestOptionalAnswersAdmitted,
} from '../../../features/onboarding/page-reads';
import { requestMediaReleaseSettings } from '../../../features/media-releases/page-reads';
import { answerEditHrefs } from '../../../ui/onboarding/answer-summary/answer-summary';
import { SettingsPage } from '../../../ui/settings/preferences/settings-page';
import {
  saveMessageRequestSettingAction,
  savePublicProfileAction,
} from './actions';
import { MessageRequestSettingForm } from '../../../ui/messaging/message-request-setting-form';
import {
  clearWatchHistoryAction,
  forgetWatchedAction,
  saveNotificationPreferencesAction,
  saveNotificationPresentationAction,
} from '../audience/actions';
import { NotificationPreferencesForm } from '../../../ui/notifications/notification-preferences-form';
import { NotificationPresentationForm } from '../../../ui/notifications/notification-presentation-form';
import { WatchHistoryList } from '../../../ui/watch-history/watch-history-list';
import { readOwnRoute, readUnlessRefused } from '../../../server/render-read';
import { ownPublicProfileSchema } from '@daisy/protocol/public-profile';
import { GET as readPublicProfileRoute } from '../../api/profile/route';
import { PublicProfileForm } from '../../../ui/settings/preferences/public-profile-form';
import { ProfilePhotoControl } from '../../../ui/settings/preferences/profile-photo-control';
import { StatusForm } from '../../../ui/people/status-form';
import { setStatusAction } from '../people/actions';
import { readChosenStatus } from '../people/read-people';
import { MediaReleaseSection } from '../../../ui/settings/media-release/media-release-section';
import {
  askClubAction,
  askReleaseAction,
  cancelReleaseAction,
  resendReleaseAction,
} from './media-release-actions';

export const metadata: Metadata = { title: 'Settings' };

/**
 * The member's display name, bio and photo (ADR 0143), through the route a
 * script would call; nothing when it could not be read.
 */
async function publicProfileSection(username: string | null) {
  const profile = await readOwnRoute(
    readPublicProfileRoute,
    '/api/profile',
    ownPublicProfileSchema,
  );
  if (profile === null) return null;
  return (
    <div className="flex flex-col gap-4">
      <ProfilePhotoControl
        name={profile.displayName ?? username ?? 'You'}
        photo={profile.photo}
        photoUploads={profile.photoUploads}
      />
      <PublicProfileForm
        action={savePublicProfileAction}
        displayName={profile.displayName}
        bio={profile.bio}
      />
    </div>
  );
}

/**
 * The member's stored notification choices and their watch history; none for
 * this render when a lane refuses their read, rather than failing Settings
 * (ISSUE-1587).
 */
async function audienceSections(userId: string) {
  const settings = await readUnlessRefused(
    () => requestAudienceSettings(userId),
    null,
  );
  if (settings === null) return {};
  const { preferences, presentation, history, messageRequestSetting } =
    settings;
  return {
    messageRequests: (
      <MessageRequestSettingForm
        action={saveMessageRequestSettingAction}
        setting={messageRequestSetting.setting}
        locked={messageRequestSetting.locked}
      />
    ),
    notifications: (
      <>
        <NotificationPresentationForm
          action={saveNotificationPresentationAction}
          presentation={presentation}
        />
        <NotificationPreferencesForm
          action={saveNotificationPreferencesAction}
          choices={preferences}
        />
      </>
    ),
    watchHistory: (
      <WatchHistoryList
        clear={clearWatchHistoryAction}
        entries={history.map((entry) => ({
          ...entry,
          forget: forgetWatchedAction.bind(null, entry.roundId),
        }))}
      />
    ),
  };
}

export default async function SettingsRoute({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireAccess('/settings', searchParams);
  const identity = await requestIdentity();
  const query = await searchParams;
  // ISSUE-324: optional answers only where they are asked (13+, ISSUE-645, decision 88).
  const [admitted, ownAnswers] = await Promise.all([
    requestOptionalAnswersAdmitted(),
    requestOnboardingAnswers(),
  ]);
  const answers = admitted ? ownAnswers : null;
  const username = claimedUsername(identity);
  const family = await requestFamilyViewer();
  // A restricted member may still read and clear what they show (ADR 0143);
  // the route decides, and answers nothing to anyone else.
  const [publicProfile, chosen, mediaRelease, parentLobbyPermissions] =
    await Promise.all([
      'principal' in identity && identity.principal.kind === 'user'
        ? publicProfileSection(username)
        : null,
      identity.state === 'member' ? readChosenStatus() : null,
      identity.state === 'member'
        ? requestMediaReleaseSettings(identity.principal.userId)
        : null,
      family?.role === 'adult' ? requestFamilyLobbyPermissions('child') : null,
    ]);
  return (
    <SettingsPage
      {...('principal' in identity && identity.principal.kind === 'user'
        ? await audienceSections(identity.principal.userId)
        : {})}
      username={username}
      familySettings={family?.role ?? null}
      showParentLobbyPermission={parentLobbyPermissions !== null}
      publicProfile={publicProfile}
      mediaRelease={
        mediaRelease ? (
          <MediaReleaseSection
            view={mediaRelease}
            actions={{
              ask: askReleaseAction,
              resend: resendReleaseAction,
              cancel: cancelReleaseAction,
              askClub: askClubAction,
            }}
          />
        ) : null
      }
      status={
        chosen ? <StatusForm action={setStatusAction} chosen={chosen} /> : null
      }
      dataRightsNotices={parseDataRightsQuery(query)}
      analytics={await requestAnalytics()}
      onboarding={
        answers === null
          ? null
          : { answers, editHrefs: answerEditHrefs('/settings', true) }
      }
    />
  );
}
