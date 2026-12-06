import { McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BrokerError, uid } from '../broker/contracts';
import { type BrokerEnv } from '../broker/db';
import { getProjectHandoff, listProjects } from '../broker/projects';
import { projectUrl } from '../broker/project-url';
import type { AppSubject } from '../mcp-app/proof';

const input = z.strictObject({ query: z.string().max(160) });
const prefix = 'sharedmind://project/';
const output = z.strictObject({ items: z.array(z.strictObject({
  type: z.literal('resource_link'), uri: z.string(), name: z.string(), description: z.string(), mimeType: z.literal('application/json'),
})).max(12) });

export const projectMentionTool: Tool = {
  name: 'find_project_mentions',
  title: 'Mention a SharedMind project',
  description: 'Find projects you can currently open by title for the composer.',
  inputSchema: z.toJSONSchema(input) as Tool['inputSchema'],
  outputSchema: z.toJSONSchema(output) as Tool['inputSchema'],
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { ui: { visibility: ['app'] }, 'openai/visibility': 'private' },
};

export async function findProjectMentions(env: BrokerEnv, subject: AppSubject, args: unknown): Promise<CallToolResult> {
  const parsed = input.safeParse(args);
  if (!parsed.success) throw new McpError(-32602, 'Supply a short project title or an empty query.');
  const { projects } = await listProjects(env, subject.userId, { channel: 'assistant', oauth: subject });
  const query = parsed.data.query.trim().toLowerCase();
  const items = projects.filter(project => project.title.toLowerCase().includes(query)).slice(0, 12)
    .map(project => ({
      type: 'resource_link', uri: prefix + project.id, name: project.title,
      description: 'SharedMind project · ' + project.role, mimeType: 'application/json',
    }));
  return { content: [], structuredContent: { items } };
}

export async function readMentionedProject(env: BrokerEnv, subject: AppSubject, uri: string) {
  if (!uri.startsWith(prefix)) return null;
  const id = uid.safeParse(uri.slice(prefix.length));
  if (!id.success) throw new McpError(-32002, 'Project unavailable.');
  try {
    const context = await getProjectHandoff(env, subject.userId, id.data, { channel: 'assistant', oauth: subject });
    const text = JSON.stringify({ url: projectUrl(env.ORIGIN, id.data), ...context });
    return { contents: [{ uri, mimeType: 'application/json', text }] };
  } catch (error) {
    if (error instanceof BrokerError) throw new McpError(-32002, 'Project unavailable. Select it again if you still have access.');
    throw error;
  }
}
