export function projectUrl(origin: string, projectId: string) {
  const url = new URL('/projects/', origin);
  url.searchParams.set('id', projectId);
  return url.href;
}

export function projectEntryUrl(origin: string, projectId: string, entryId: string) {
  return projectUrl(origin, projectId) + '#entry-' + encodeURIComponent(entryId);
}
