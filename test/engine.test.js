/**
 * engine 的行为测试：只测删除引擎自身（纯 Node，不碰宿主）。
 *
 * 跑法：npm test（node --test）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as engine from '../lib/engine.js';

const ID = 'session-11111111-2222-3333-4444-555555555555';
const GONE = 'session-99999999-8888-7777-6666-555555555555';

/** 造一个最小 DSH 根：一个带日志的会话、一份投影缓存、一条工作区记录。 */
async function makeRoot() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-delete-'));
  const dir = join(root, 'sessions', 'ws-a', ID);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, engine.LOG_NAME), 'not-a-real-log');
  await mkdir(join(root, 'storages', 'session_projcache', 'sessions'), { recursive: true });
  await writeFile(join(root, 'storages', 'session_projcache', 'sessions', `${ID}.json`), '{}');
  await writeFile(
    join(root, 'storages', 'workspace.json'),
    JSON.stringify({
      tables: { workspaces: { 'ws-1': { title: '默认工作区', sessionIds: [ID, 'session-keep-me'] } } },
      global: { archivedSessionIds: [ID], pinnedSessionIds: [ID] },
    }),
  );
  return root;
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readRecord(root) {
  return JSON.parse(await readFile(join(root, 'storages', 'workspace.json'), 'utf8'));
}

test('plan：正常会话给出清单，归档与置顶都在清单里', async () => {
  const root = await makeRoot();
  const value = await engine.plan(root, ID);

  assert.equal(value.missing, undefined);
  assert.equal(value.tree.length, 1);
  assert.equal(value.projectionCache.length, 1);
  assert.deepEqual(value.workspace.archived, [ID]);
  assert.deepEqual(value.workspace.pinned, [ID]);
  assert.equal(value.summary.archived, true);
});

test('plan：磁盘上没有的会话不抛错，标成 missing 并说明记录里是否还有它', async () => {
  const root = await makeRoot();
  const value = await engine.plan(root, GONE);

  assert.equal(value.missing, true);
  assert.equal(value.known, false);
  assert.equal(value.tree.length, 0);
});

test('plan：非法会话 id 直接拒绝', async () => {
  const root = await makeRoot();
  await assert.rejects(() => engine.plan(root, '../../etc/passwd'));
});

test('apply：删日志与投影缓存、摘成员与置顶，但保留归档集合', async () => {
  const root = await makeRoot();
  const value = await engine.plan(root, ID);
  const result = await engine.apply(root, value);

  assert.equal(result.failures.length, 0);
  assert.equal(await exists(join(root, 'sessions', 'ws-a', ID)), false);
  assert.equal(await exists(join(root, 'storages', 'session_projcache', 'sessions', `${ID}.json`)), false);

  const record = await readRecord(root);
  assert.deepEqual(record.tables.workspaces['ws-1'].sessionIds, ['session-keep-me']);
  assert.deepEqual(record.global.pinnedSessionIds, []);
  // 归档刻意保留：它就是默认视图（隐藏已归档）挡住这一行的依据
  assert.deepEqual(record.global.archivedSessionIds, [ID]);
});

test('apply：清理残留（missing）时把归档集合里那条 id 也摘掉', async () => {
  const root = await makeRoot();
  const value = await engine.plan(root, GONE);
  await engine.apply(root, {
    ...value,
    // 让残留 id 恰好是工作区记录里的那个
    sessionId: ID,
  });
  const record = await readRecord(root);
  assert.deepEqual(record.global.archivedSessionIds, []);
  assert.deepEqual(record.global.pinnedSessionIds, []);
});

test('stripWorkspaceRecord：keepArchived 为 false 时归档与置顶一起清', () => {
  const record = {
    tables: { workspaces: { 'ws-1': { sessionIds: [ID, 'other'] } } },
    global: { archivedSessionIds: [ID], pinnedSessionIds: [ID] },
  };
  const changed = engine.stripWorkspaceRecord(record, [ID], { keepArchived: false });

  assert.equal(changed, true);
  assert.deepEqual(record.tables.workspaces['ws-1'].sessionIds, ['other']);
  assert.deepEqual(record.global.archivedSessionIds, []);
  assert.deepEqual(record.global.pinnedSessionIds, []);
});

test('stripWorkspaceRecord：没有可摘的 id 时报告未改动', () => {
  const record = { tables: { workspaces: {} }, global: { archivedSessionIds: [], pinnedSessionIds: [] } };
  assert.equal(engine.stripWorkspaceRecord(record, [ID]), false);
});
