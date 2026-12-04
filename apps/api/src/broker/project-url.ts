export function projectUrl(origin: string, projectId: string) {
  const url = new URL('/projects/', origin);
  url.searchParams.set('id', projectId);
  return url.href;
}
