export const pilotWorkflows = [
  "studio-contractor", "team-handoff", "client-handoff",
] as const;

export const pilotWorkflowLabels: Record<(typeof pilotWorkflows)[number], string> = {
  "studio-contractor": "Studio and freelancer",
  "team-handoff": "Two people on the same team",
  "client-handoff": "Studio and client",
};
