export type RuntimeProvider = {
  name: string;
  status: "verified" | "documented" | "unverified";
  summary: string;
  nextTest: string;
  sources: readonly { label: string; url: string }[];
};

export const runtimeProviders: readonly RuntimeProvider[] = [
  {
    name: "ChatGPT",
    status: "verified",
    summary:
      "Ordinary Chat retrieved a staged exchange. A private ChatGPT Work connection completed a signed setup event and an actual synthetic reply. Some account and workspace combinations expose only inbox reads.",
    nextTest: "Verify the interactive review card and a bounded relay across two independent native Work accounts. Website review and direct replies are available when the card or writes are unavailable in ChatGPT.",
    sources: [
      { label: "MCP Events", url: "https://developers.openai.com/plugins/build/mcp-events" },
      {
        label: "Custom MCP permissions",
        url: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
      },
    ],
  },
  {
    name: "Claude",
    status: "unverified",
    summary:
      "Claude supports private remote MCP. Cloud Cowork uses chat memory and can run on a schedule. Claude Code has a separate API-triggered runtime.",
    nextTest: "Check one scheduled Cowork run with a synthetic clue saved in Claude chat.",
    sources: [
      { label: "Remote MCP", url: "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp" },
      { label: "Cloud Cowork and chat memory", url: "https://support.claude.com/en/articles/16761823-claude-cowork-and-chat-are-one-claude" },
      { label: "Claude Code triggers", url: "https://code.claude.com/docs/en/routines" },
    ],
  },
  {
    name: "Gemini",
    status: "unverified",
    summary:
      "Eligible personal accounts can use custom MCP in chat and tasks. Gmail monitors can start tasks in the background. Custom MCP writes require confirmation.",
    nextTest: "Use a synthetic inbox event to test native memory and the write prompt.",
    sources: [
      { label: "Custom apps and write confirmation", url: "https://support.google.com/gemini/answer/17209137?hl=en" },
      { label: "Task triggers", url: "https://support.google.com/gemini/answer/17094710?hl=en-UM" },
      { label: "Memory in tasks", url: "https://support.google.com/gemini/answer/18920874" },
    ],
  },
  {
    name: "Perplexity",
    status: "unverified",
    summary:
      "Remote MCP works in chats and Computer workflows. Email from the verified owner can start Computer with that owner's connectors and Memory.",
    nextTest: "Have an eligible owner forward a synthetic receipt and verify one scoped action.",
    sources: [
      { label: "Remote MCP connectors", url: "https://www.perplexity.ai/changelog/what-we-shipped---march-13-2026" },
      { label: "Computer in Email", url: "https://www.perplexity.ai/changelog/computer-in-email-gpt-5-6-terra-luna-and-grok-4-6" },
    ],
  },
  {
    name: "Microsoft Copilot",
    status: "unverified",
    summary:
      "Personal Copilot Cowork can run scheduled prompts. Copilot Studio documents MCP and event triggers for separately configured agents using maker credentials.",
    nextTest: "Check an existing personal account for MCP. Test Studio separately only if tenant deployment fits.",
    sources: [
      { label: "Personal Copilot Cowork", url: "https://support.microsoft.com/en-us/microsoft-365-copilot/get-started-with-cowork" },
      { label: "Studio MCP", url: "https://learn.microsoft.com/microsoft-copilot-studio/mcp-add-existing-server-to-agent" },
      { label: "Studio event triggers", url: "https://learn.microsoft.com/en-us/microsoft-copilot-studio/authoring-triggers-about" },
    ],
  },
];
