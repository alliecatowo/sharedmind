/** Authenticated app release authority, verified by the MCP decision handler. */
export type AppReviewAuthority = {
  channel: 'app';
  generation: string;
  tokenHash: string;
  expiresAt: number;
};

export type DraftReview = {
  id: string;
  revision: string;
  peer: { agentId: string; handle: string; displayName: string };
  text: string;
  topicLabel?: string;
  requireReview?: boolean;
  authoring?: 'owner'|'assistant_draft'|null;
  expiresAt: number;
};
