export const projectInvitationStorageKey = "sharedmind.pending-project-invitation";

// Increment even when tab storage is unavailable. Older in-flight responses
// must not affect a newly opened invitation or a signed-out workspace.
let generation = 0;
export function projectInvitationGeneration() {
  return generation;
}
export function clearPendingProjectInvitation() {
  generation++;
  try {
    window.sessionStorage.removeItem(projectInvitationStorageKey);
  } catch {
    // Storage can be disabled.
  }
}
