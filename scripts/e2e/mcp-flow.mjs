// StickyFlow — End-to-end MCP flow test.
//
// Connects to the running Streamable HTTP MCP endpoint exactly like a hosted
// AI agent would (Bearer token, JSON-RPC over HTTP with SSE responses), then
// exercises a realistic task lifecycle and asserts on every step:
//
//   initialize → tools/list → list_columns → create_task → create_subtask
//   → update_subtask_status → move_task_to_column → add_note → list_tags
//   → create_tag → add_tag_to_task → complete_task → archive_task
//
// Config is read from .kiro/settings/mcp.json (the same config the IDE uses) or
// overridden via env: KANBAN_MCP_SERVER_URL, KANBAN_MCP_TOKEN.
//
// Exit 0 = all assertions passed; non-zero = failure (prints the failing step).
// Run:  node scripts/e2e/mcp-flow.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..');

// ─── Config resolution ───────────────────────────────────────────────────────

function loadConfig() {
  let url = process.env.KANBAN_MCP_SERVER_URL;
  let token = process.env.KANBAN_MCP_TOKEN;
  if (!url || !token) {
    const cfgPath = resolve(repoRoot, '.kiro', 'settings', 'mcp.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    const env = cfg.mcpServers?.stickyflow?.env ?? {};
    url = url ?? env.KANBAN_MCP_SERVER_URL;
    token = token ?? env.KANBAN_MCP_TOKEN;
  }
  if (!url || !token) {
    throw new Error('Missing MCP server URL or token (set KANBAN_MCP_SERVER_URL / KANBAN_MCP_TOKEN or .kiro/settings/mcp.json).');
  }
  return { url, token };
}

const { url, token } = loadConfig();
const healthUrl = url.replace(/\/mcp$/, '/health');

// ─── Low-level JSON-RPC over Streamable HTTP ───────────────────────────────────

let nextId = 1;

async function parseBody(response) {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    const text = await response.text();
    const dataLines = text
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6));
    if (dataLines.length === 0) return null;
    return JSON.parse(dataLines.join(''));
  }
  const text = await response.text();
  return text.length === 0 ? null : JSON.parse(text);
}

async function rpc(method, params, { id = nextId++ } = {}) {
  const message = { jsonrpc: '2.0', id, method };
  if (params !== undefined) message.params = params;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(message),
  });
  const body = await parseBody(response);
  return { status: response.status, body };
}

/** Calls an MCP tool and returns the parsed JSON payload from the text content. */
async function callTool(name, args = {}) {
  const { status, body } = await rpc('tools/call', { name, arguments: args });
  if (status !== 200) throw new Error(`${name}: HTTP ${status} — ${JSON.stringify(body)}`);
  if (body?.error) throw new Error(`${name}: JSON-RPC error — ${JSON.stringify(body.error)}`);
  const content = body?.result?.content;
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error(`${name}: no content in result — ${JSON.stringify(body)}`);
  }
  if (body.result.isError) {
    throw new Error(`${name}: tool error — ${content.map((c) => c.text).join(' ')}`);
  }
  const text = content[0].text;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

// ─── Assertion helpers ─────────────────────────────────────────────────────────

let passed = 0;
const steps = [];
function check(label, condition, detail) {
  if (!condition) {
    throw new Error(`ASSERT FAILED: ${label}${detail ? ` — ${detail}` : ''}`);
  }
  passed++;
  steps.push(`  ✓ ${label}`);
  console.log(`  ✓ ${label}`);
}

async function waitForHealth(timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(healthUrl);
      if (r.ok) {
        const j = await r.json();
        if (j.status === 'ok') return;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Server health check did not pass within ${timeoutMs}ms at ${healthUrl}`);
}

// ─── The flow ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nStickyFlow MCP E2E flow\n  endpoint: ${url}\n`);

  console.log('[0] Waiting for server health…');
  await waitForHealth();
  check('server is healthy', true);

  console.log('\n[1] initialize handshake');
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'stickyflow-e2e', version: '1.0.0' },
  });
  check('initialize returns 200', init.status === 200, `status=${init.status}`);
  check('initialize has serverInfo', !!init.body?.result?.serverInfo, JSON.stringify(init.body));

  console.log('\n[2] tools/list discovery');
  const list = await rpc('tools/list');
  const tools = list.body?.result?.tools ?? [];
  const toolNames = tools.map((t) => t.name);
  check('tools/list returns 200', list.status === 200);
  check('catalog contains create_task', toolNames.includes('create_task'), toolNames.join(','));
  check('catalog contains list_columns', toolNames.includes('list_columns'));
  check('catalog contains complete_task', toolNames.includes('complete_task'));

  console.log('\n[3] list_columns');
  const columnsResult = await callTool('list_columns', {});
  const columns = columnsResult.entities ?? [];
  check('list_columns returns entities', columns.length > 0, JSON.stringify(columnsResult));
  const todo = columns.find((c) => /to.?do/i.test(c.name) || c.baseGroup === 'To Do');
  const doing = columns.find((c) => c.baseGroup === 'Doing');
  const doneColumn = columns.find((c) => c.baseGroup === 'Done');
  check('a "To Do" column exists', !!todo, columns.map((c) => `${c.name}:${c.baseGroup}`).join(','));
  check('a "Doing" column exists', !!doing);
  check('a "Done" column exists', !!doneColumn);

  console.log('\n[4] create_task');
  const title = `E2E task ${new Date().toISOString()} #${Math.floor(Math.random() * 1e6)}`;
  const created = await callTool('create_task', {
    title,
    description: 'Created by automated MCP E2E flow',
    category: 'e2e',
  });
  const taskId = created.entityId;
  check('create_task returns an entityId', typeof taskId === 'string' && taskId.length > 0, JSON.stringify(created));
  check('created task title matches', created.entityState?.title === title, JSON.stringify(created.entityState?.title));

  console.log('\n[5] create_subtask + update_subtask_status');
  // create_subtask returns the created subtask as the affected entity.
  const withSub = await callTool('create_subtask', { taskId, title: 'E2E subtask' });
  const subtaskId = withSub.entityId;
  check('subtask was created', typeof subtaskId === 'string' && subtaskId.length > 0, JSON.stringify(withSub));
  check('subtask title matches', withSub.entityState?.title === 'E2E subtask', JSON.stringify(withSub.entityState));
  // update_subtask_status returns the parent task with its subtasks array.
  const subDone = await callTool('update_subtask_status', { taskId, subtaskId, status: 'done' });
  const updatedSub = (subDone.entityState?.subtasks ?? []).find((s) => s.id === subtaskId);
  check('subtask status updated to done', updatedSub?.status === 'done', JSON.stringify(updatedSub));

  console.log('\n[6] move_task_to_column → Doing');
  // Task references its current column through the `status` field (= Column.id).
  const moved = await callTool('move_task_to_column', { taskId, columnId: doing.id });
  check('task moved to Doing column', moved.entityState?.status === doing.id, JSON.stringify(moved.entityState?.status));

  console.log('\n[7] add_note');
  const noted = await callTool('add_note', { taskId, content: 'E2E note: flow progressing.' });
  check('add_note succeeded', !!noted.entityId || !!noted.entityState, JSON.stringify(noted));

  console.log('\n[8] tags: list_tags → create_tag → add_tag_to_task');
  const uniqueTag = `e2e-${Math.floor(Math.random() * 1e6)}`;
  const createdTag = await callTool('create_tag', { name: uniqueTag });
  const tagId = createdTag.entityId;
  check('create_tag returns entityId', typeof tagId === 'string' && tagId.length > 0, JSON.stringify(createdTag));
  const listTags = await callTool('list_tags', {});
  const tagNames = (listTags.entities ?? []).map((t) => t.name);
  check('new tag appears in list_tags', tagNames.includes(uniqueTag), tagNames.join(','));
  const tagged = await callTool('add_tag_to_task', { taskId, tagId });
  const taskTagIds = (tagged.entityState?.tags ?? []).map((t) => t.id ?? t.tagId ?? t);
  check('tag attached to task', taskTagIds.includes(tagId), JSON.stringify(tagged.entityState?.tags));

  console.log('\n[9] complete_task (and idempotent re-complete)');
  // Completing moves the task into the "Done" column → status === doneColumn.id.
  const completed = await callTool('complete_task', { taskId });
  check('task moved to Done column', completed.entityState?.status === doneColumn.id, JSON.stringify(completed.entityState?.status));
  const recompleted = await callTool('complete_task', { taskId });
  check('complete_task is idempotent', recompleted.entityState?.status === doneColumn.id);

  console.log('\n[10] archive_task (and idempotent re-archive)');
  const archived = await callTool('archive_task', { taskId });
  check('task is archived', archived.entityState?.archived === true, JSON.stringify(archived.entityState?.archived));
  const rearchived = await callTool('archive_task', { taskId });
  check('archive_task is idempotent', rearchived.entityState?.archived === true);

  console.log('\n[11] negative: invalid args are rejected');
  let rejected = false;
  try {
    await callTool('create_task', {}); // missing required "title"
  } catch {
    rejected = true;
  }
  check('create_task without title is rejected', rejected);

  console.log('\n[12] verbosity=summary returns a compact, context-complete projection');
  // Fresh task with a subtask, a note and a tag so the projection has content.
  const sumTask = await callTool('create_task', { title: `E2E summary ${Date.now()}` });
  const sumId = sumTask.entityId;
  const sumSub = await callTool('create_subtask', { taskId: sumId, title: 'summary subtask' });
  await callTool('add_note', { taskId: sumId, content: 'note body that should be previewed only' });
  const sumTag = await callTool('create_tag', { name: `e2e-sum-${Math.floor(Math.random() * 1e6)}` });
  // Attach the tag using summary verbosity and assert the compact shape.
  const summary = await callTool('add_tag_to_task', { taskId: sumId, tagId: sumTag.entityId, verbosity: 'summary' });
  const s = summary.entityState ?? {};
  check('summary keeps task id + column', s.id === sumId && typeof s.columnId === 'string', JSON.stringify(s));
  check('summary keeps progress counts', s.progress && typeof s.progress.total === 'number', JSON.stringify(s.progress));
  check('summary keeps actionable subtask refs', Array.isArray(s.subtasks) && s.subtasks.some((x) => x.id === sumSub.entityId), JSON.stringify(s.subtasks));
  check('summary keeps tag refs', Array.isArray(s.tags) && s.tags.some((t) => t.id === sumTag.entityId), JSON.stringify(s.tags));
  check('summary reduces notes to count + preview', s.notes && s.notes.count >= 1 && (s.notes.latest?.preview?.length ?? 0) > 0, JSON.stringify(s.notes));
  check('summary drops verbose fields (description/creator/timestamps)', s.description === undefined && s.creator === undefined && s.createdAt === undefined, JSON.stringify(Object.keys(s)));
  // Full mode (default) still returns the verbose entity for comparison.
  const full = await callTool('add_note', { taskId: sumId, content: 'second note' });
  check('full mode (default) still returns verbose note entity', typeof full.entityState?.createdAt === 'string', JSON.stringify(full.entityState));

  console.log(`\n✅ E2E PASSED — ${passed} assertions across 12 stages.\n`);
}

main().catch((err) => {
  console.error(`\n❌ E2E FAILED: ${err.message}\n`);
  process.exitCode = 1;
});
