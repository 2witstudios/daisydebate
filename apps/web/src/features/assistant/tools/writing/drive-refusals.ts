import { isAppError } from '@daisy/errors';
import { refused, type ToolRefused } from '../tool';

/**
 * What a drive operation's refusal reads as. A drive that is full or nested
 * too deep answers CONFLICT; a missing or foreign id answers NOT_FOUND; a name
 * or body the drive will not hold answers VALIDATION or PAYLOAD_TOO_LARGE.
 * Anything else is not a refusal and is rethrown.
 */
export function driveRefusal(error: unknown): ToolRefused {
  const code = isAppError(error) ? error.code : null;
  if (code === 'NOT_FOUND')
    return refused(
      'not-found',
      'There is no such document or folder in the member’s drive.',
    );
  if (code === 'CONFLICT')
    return refused(
      'limit',
      'The drive cannot hold that: it is full (500 documents, 500 folders) or the folders would nest more than 8 deep. Tell the member.',
    );
  if (code === 'PAYLOAD_TOO_LARGE')
    return refused(
      'too-large',
      'That is larger than a document may be (200,000 bytes).',
    );
  if (code === 'VALIDATION')
    return refused(
      'invalid',
      'The drive did not accept that. A name is 1 to 120 characters, and content must be HTML blocks.',
    );
  throw error;
}
