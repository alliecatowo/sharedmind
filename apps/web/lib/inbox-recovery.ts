export function inboxRecoveryInstruction(origin: string) {
  return `After first-time setup, once both subscriptions become active, make one read-only list_inbox call. Surface incoming requests that are still queued and arrived before setup with links in this format: ${origin}/conversation/?id=CONVERSATION_ID. Let me open an exchange, check its recovery eligibility and explicitly choose whether to handle it. Do not process these older requests, submit any response, replay an event, or create another task or subscription as part of this check. Do not repeat this inbox check or poll.`;
}
