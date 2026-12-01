import { scrubUrls, withoutUrlQueries } from './url-queries';

/** Attributes that hold a payload, a header or a person: dropped outright. */
const DROPPED_ATTRIBUTE =
  /^(?:db\.statement|db\.query\.(?:text|parameter.*)|http\.request\.(?:body|header.*)|user\.(?:email|name|ip_address))$/;

const scrubAttributes = (
  attributes: Record<string, unknown>,
): Record<string, unknown> =>
  scrubUrls(
    Object.fromEntries(
      Object.entries(attributes).filter(
        ([key]) => !DROPPED_ATTRIBUTE.test(key),
      ),
    ),
  ) as Record<string, unknown>;

/**
 * Streamed spans do not pass through beforeSend or beforeSendTransaction
 * (Sentry11). No URL in a span's name or any attribute keeps its query or
 * fragment (LAUNCH-3), whichever key the SDK used, and a database span is
 * named for its kind alone.
 */
export function scrubSpan<
  S extends {
    name: string;
    attributes: Record<string, unknown>;
    links?: readonly { attributes?: Record<string, unknown> }[];
  },
>(span: S): S {
  return {
    ...span,
    name:
      span.attributes['db.system'] || span.attributes['db.system.name']
        ? 'db.query'
        : withoutUrlQueries(span.name.split(/[?#]/)[0]!),
    attributes: scrubAttributes(span.attributes),
    ...(span.links
      ? {
          links: span.links.map((link) => ({
            ...link,
            ...(link.attributes
              ? { attributes: scrubAttributes(link.attributes) }
              : {}),
          })),
        }
      : {}),
  };
}
