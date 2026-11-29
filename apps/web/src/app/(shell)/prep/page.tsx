import type { Metadata } from 'next';
import { idSchema } from '@daisy/protocol/primitives';
import { redirect } from 'next/navigation';
import type { SearchParams } from '../../../features/access/decision';
import { driveNoticeText } from '../../../features/documents/drive-return';
import { requireAccess } from '../../../features/access/page-access';
import { PrepWorkspace } from '../../../ui/prep/prep-workspace';
import { assistantAvailableTo } from '../../../features/assistant/page-reads';
import { requestMemberDrive } from '../../../features/documents/page-reads';

export const metadata: Metadata = { title: 'Prep' };

/** Prep is where a member's documents open: one tree, the same as in a Round. */
export default async function PrepPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const identity = await requireAccess('/prep', searchParams);
  const drive = requestMemberDrive(identity);
  if (drive === null) redirect('/');
  const { principal, operations } = drive;
  const [page, folders, params, recent, assistant] = await Promise.all([
    operations.listDrive(principal, { folderId: null, after: null }),
    operations.listFolders(principal),
    searchParams,
    operations.recent(principal),
    assistantAvailableTo(identity),
  ]);
  return (
    <div data-workspace className="flex min-h-0 flex-1 flex-col">
      <PrepWorkspace
        principalId={principal.userId}
        initial={{ ...page, folders, recent: recent.documents }}
        notice={driveNoticeText(params.notice)}
        openId={
          typeof params.open === 'string' &&
          idSchema.safeParse(params.open).success
            ? params.open
            : null
        }
        assistant={assistant}
      />
    </div>
  );
}
