/**
 * Reads the paths out of a `files.changed` batch on `plugin:kumikit.files/changes/<workspace>`.
 * A plugin topic's messages arrive as `bus.message` with `{ publisher, kind, data }`
 * (protocol 0.25). Any other event, or a malformed one, gives no paths.
 */
export function extractChangedPaths(event: { kind?: string; data?: unknown }): string[] {
  if (event.kind !== 'bus.message') return [];
  const message = event.data as { kind?: unknown; data?: { events?: { path?: unknown }[] } } | null;
  if (!message || message.kind !== 'files.changed') return [];
  const list = message.data?.events;
  if (!Array.isArray(list)) return [];
  return list.map((e) => (typeof e?.path === 'string' ? e.path : '')).filter(Boolean);
}
