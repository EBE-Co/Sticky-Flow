// Measures the response-size delta between verbosity=full and verbosity=summary
// for a Task-returning MCP tool, on a realistic task (subtasks + notes + tags).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cfg = JSON.parse(readFileSync(resolve(repoRoot, '.kiro/settings/mcp.json'), 'utf-8'));
const env = cfg.mcpServers.stickyflow.env;
const url = env.KANBAN_MCP_SERVER_URL;
const token = env.KANBAN_MCP_TOKEN;
let id = 1;

async function rpc(method, params) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
  });
  const text = await r.text();
  const data = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('');
  return JSON.parse(data);
}
const tool = (name, args) => rpc('tools/call', { name, arguments: args }).then((b) => b.result.content[0].text);

const task = JSON.parse(await tool('create_task', { title: 'Measure task', description: 'A reasonably long description '.repeat(4), category: 'measurement' }));
const taskId = task.entityId;
for (const t of ['Spec', 'Build', 'Test', 'Ship']) await tool('create_subtask', { taskId, title: t });
for (let i = 0; i < 3; i++) await tool('add_note', { taskId, content: `Progress note ${i}: ` + 'details '.repeat(10) });
const tag = JSON.parse(await tool('create_tag', { name: `measure-${Date.now()}` }));

const full = await tool('add_tag_to_task', { taskId, tagId: tag.entityId });
const summary = await tool('add_tag_to_task', { taskId, tagId: tag.entityId, verbosity: 'summary' });

const est = (s) => Math.round(s.length / 4); // rough token estimate (~4 chars/token)
console.log(`\nResponse size for add_tag_to_task on a task with 4 subtasks, 3 notes, 1 tag:`);
console.log(`  full    : ${full.length} chars  (~${est(full)} tokens)`);
console.log(`  summary : ${summary.length} chars  (~${est(summary)} tokens)`);
const saved = full.length - summary.length;
console.log(`  saved   : ${saved} chars  (~${est(full) - est(summary)} tokens, ${Math.round((saved / full.length) * 100)}% smaller)\n`);
