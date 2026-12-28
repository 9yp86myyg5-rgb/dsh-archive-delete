/**
 * 会话删除引擎（纯 Node，无宿主依赖，可在仓库外跑单测）。
 *
 * 只做两件事：
 * - `plan()`：把「删掉这个会话」变成一份可审阅的清单（哪些日志目录、哪些投影缓存、
 *   涉及哪个工作区、有多少子代理会话），不做任何写操作。
 * - `apply()`：按清单删除日志目录、投影缓存，并从工作区记录里摘掉这些 id。
 *
 * 运行中会话的停止不在这里：那要走宿主的工作区注册表（归档 + stopActivity），
 * 由 lib/index.js 先做，再调本模块。
 *
 * @module dsh-archive-delete/engine
 */
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

export const LOG_NAME = 'session.v4.jsonl.zstd';
const ID_PATTERN = /^(session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 默认 DSH 根目录。 */
export function defaultDshRoot() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh');
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !ID_PATTERN.test(sessionId)) {
    throw new Error(`不是合法的会话 id：${String(sessionId)}`);
  }
  return sessionId;
}

/** 读一份会话日志的 header（首行）。读不出就返回 undefined，不猜。 */
async function readHeader(logFile) {
  try {
    const raw = await readFile(logFile);
    const text = zstdDecompressSync(raw).toString('utf8');
    const line = text.split('\n', 1)[0];
    const header = JSON.parse(line);
    return header && typeof header.id === 'string' ? header : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 扫描磁盘上所有会话：`<root>/sessions/<工作区编码目录>/<会话目录>/session.v4.jsonl.zstd`。
 *
 * @param root - DSH 根目录。
 * @returns 以会话 id 为键的索引。
 */
export async function scan(root = defaultDshRoot()) {
  const sessionsRoot = join(root, 'sessions');
  const index = new Map();
  let wsDirs = [];
  try {
    wsDirs = await readdir(sessionsRoot, { withFileTypes: true });
  } catch {
    return index;
  }
  for (const wsEntry of wsDirs) {
    if (!wsEntry.isDirectory()) continue;
    const wsDir = join(sessionsRoot, wsEntry.name);
    let sessionDirs = [];
    try {
      sessionDirs = await readdir(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of sessionDirs) {
      if (!entry.isDirectory()) continue;
      const dir = join(wsDir, entry.name);
      const logFile = join(dir, LOG_NAME);
      let size = 0;
      try {
        size = (await stat(logFile)).size;
      } catch {
        continue; // 没有日志文件的目录不是会话目录
      }
      const header = await readHeader(logFile);
      const id = header?.id ?? entry.name;
      index.set(id, {
        id,
        dir,
        logFile,
        size,
        workspaceDir: wsEntry.name,
        cwd: header?.cwd,
        parentSession: header?.parentSession,
        origin: header?.origin,
        depth: header?.delegationDepth ?? 0,
        createdAt: header?.createdAt,
      });
    }
  }
  return index;
}

/** 会话自己 + 全部下级子代理会话（按 parentSession 递归，深度优先，先子后父）。 */
export function collectTree(index, sessionId) {
  assertSessionId(sessionId);
  const root = index.get(sessionId);
  if (root === undefined) throw new Error(`磁盘上找不到会话：${sessionId}`);
  const children = new Map();
  for (const item of index.values()) {
    if (item.parentSession === undefined) continue;
    const list = children.get(item.parentSession) ?? [];
    list.push(item);
    children.set(item.parentSession, list);
  }
  const ordered = [];
  const seen = new Set();
  const walk = (item) => {
    if (seen.has(item.id)) return; // 环形引用防护
    seen.add(item.id);
    for (const child of children.get(item.id) ?? []) walk(child);
    ordered.push(item); // 后序：子代理先删，父会话最后
  };
  walk(root);
  return ordered;
}

/** 一个会话的投影缓存候选文件（同 id 可能有两种命名）。 */
export async function projectionCacheFiles(root, sessionId) {
  const dir = join(root, 'storages', 'session_projcache', 'sessions');
  const candidates = [join(dir, `${sessionId}.json`), join(dir, `session-${sessionId}.json`)];
  const existing = [];
  for (const file of new Set(candidates)) {
    try {
      const info = await stat(file);
      if (info.isFile()) existing.push({ file, size: info.size });
    } catch {
      // 不存在就跳过
    }
  }
  return existing;
}

/** 读工作区记录（`<root>/storages/workspace.json`）。读不到返回 undefined。 */
export async function readWorkspaceRecord(root) {
  try {
    const text = await readFile(join(root, 'storages', 'workspace.json'), 'utf8');
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 这些会话在工作区记录里的位置：属于哪些工作区、是否归档、是否置顶。 */
export function workspacePlacement(record, sessionIds) {
  const wanted = new Set(sessionIds);
  const workspaces = [];
  const table = record?.tables?.workspaces ?? {};
  for (const [workspaceId, item] of Object.entries(table)) {
    const hits = (item?.sessionIds ?? []).filter((id) => wanted.has(id));
    if (hits.length === 0) continue;
    workspaces.push({ workspaceId, title: item.title, path: item.path, sessionIds: hits });
  }
  const global = record?.global ?? {};
  return {
    workspaces,
    archived: (global.archivedSessionIds ?? []).filter((id) => wanted.has(id)),
    pinned: (global.pinnedSessionIds ?? []).filter((id) => wanted.has(id)),
  };
}

/**
 * 生成删除清单（只读，不写盘）。
 *
 * 会话在磁盘上已经没有了、只剩列表与归档记录里的 id 时，不抛错，返回 `missing: true`
 * 的清单：这类行是「磁盘已清、界面还在」的残留，只需要清记录，不需要删盘。
 *
 * @param root - DSH 根目录。
 * @param sessionId - 目标会话。
 * @param index - 复用已扫描的索引；省略时现场扫描。
 */
export async function plan(root, sessionId, index) {
  assertSessionId(sessionId);
  const scanned = index ?? (await scan(root));
  const record = await readWorkspaceRecord(root);
  let tree;
  try {
    tree = collectTree(scanned, sessionId);
  } catch {
    // 磁盘上找不到：可能只剩工作区/归档记录。不视为错误，按「仅清记录」处理。
    const placement = workspacePlacement(record, [sessionId]);
    const known = placement.workspaces.length > 0
      || placement.archived.length > 0
      || placement.pinned.length > 0;
    return {
      sessionId,
      missing: true,
      known,
      tree: [],
      subagents: 0,
      projectionCache: [],
      workspace: placement,
      logBytes: 0,
      cacheBytes: 0,
      totalBytes: 0,
      summary: {
        sessions: 0,
        subagents: 0,
        logBytes: 0,
        cacheBytes: 0,
        workspaces: placement.workspaces.map((item) => item.title ?? item.workspaceId),
        archived: placement.archived.length > 0,
        pinned: placement.pinned.length > 0,
        missing: true,
        known,
      },
    };
  }
  const ids = tree.map((item) => item.id);
  const caches = [];
  for (const id of ids) caches.push(...(await projectionCacheFiles(root, id)));
  const placement = workspacePlacement(record, ids);
  const logBytes = tree.reduce((sum, item) => sum + item.size, 0);
  const cacheBytes = caches.reduce((sum, item) => sum + item.size, 0);
  return {
    sessionId,
    title: scanned.get(sessionId)?.cwd ?? undefined,
    tree: tree.map((item) => ({
      id: item.id,
      logFile: item.logFile,
      dir: item.dir,
      size: item.size,
      parentSession: item.parentSession,
      depth: item.depth,
      workspaceDir: item.workspaceDir,
    })),
    subagents: tree.length - 1,
    projectionCache: caches,
    workspace: placement,
    logBytes,
    cacheBytes,
    totalBytes: logBytes + cacheBytes,
    // 供界面显示的摘要句
    summary: {
      sessions: tree.length,
      subagents: tree.length - 1,
      logBytes,
      cacheBytes,
      workspaces: placement.workspaces.map((item) => item.title ?? item.workspaceId),
      archived: placement.archived.length > 0,
      pinned: placement.pinned.length > 0,
    },
  };
}

/**
 * 从工作区记录里摘掉这些 id（成员表、置顶集合，按选项处理归档集合）。返回是否真的改了。
 *
 * `options.keepArchived` 默认 true：归档集合是「这一行被隐藏已归档挡在默认视图外」的依据，
 * 正常删除要保留它；只有清理残留（磁盘已无此会话）时才传 false 把那条 id 一并摘掉。
 */
export function stripWorkspaceRecord(record, sessionIds, options = {}) {
  const wanted = new Set(sessionIds);
  let changed = false;
  const table = record?.tables?.workspaces;
  if (table !== undefined && table !== null) {
    for (const item of Object.values(table)) {
      if (!Array.isArray(item?.sessionIds)) continue;
      const kept = item.sessionIds.filter((id) => !wanted.has(id));
      if (kept.length !== item.sessionIds.length) {
        item.sessionIds = kept;
        changed = true;
      }
    }
  }
  const global = record?.global;
  if (global !== undefined && global !== null) {
    const keys = options.keepArchived === false ? ['archivedSessionIds', 'pinnedSessionIds'] : ['pinnedSessionIds'];
    for (const key of keys) {
      if (!Array.isArray(global[key])) continue;
      const kept = global[key].filter((id) => !wanted.has(id));
      if (kept.length !== global[key].length) {
        global[key] = kept;
        changed = true;
      }
    }
  }
  return changed;
}

async function writeFileAtomic(file, text) {
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temp, text, 'utf8');
  await rename(temp, file);
}

/**
 * 执行删除清单。
 *
 * 顺序：先子代理后父会话删日志目录 → 删投影缓存 → 摘工作区记录。
 * 单步失败不掩盖其他步骤，结果里逐条列出。
 *
 * @param root - DSH 根目录。
 * @param planValue - {@link plan} 的返回值。
 * @param options.cleanWorkspace - 是否改写工作区记录（默认 true）。
 */
export async function apply(root, planValue, options = {}) {
  const removed = [];
  const failures = [];
  const missing = planValue.missing === true;
  const ids = missing ? [planValue.sessionId] : planValue.tree.map((item) => item.id);

  for (const item of planValue.tree) {
    try {
      await rm(item.dir, { recursive: true, force: true });
      removed.push({ kind: 'session-log', id: item.id, path: item.dir });
    } catch (error) {
      failures.push({ kind: 'session-log', id: item.id, path: item.dir, error: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const item of planValue.projectionCache) {
    try {
      await rm(item.file, { force: true });
      removed.push({ kind: 'projection-cache', path: item.file });
    } catch (error) {
      failures.push({ kind: 'projection-cache', path: item.file, error: error instanceof Error ? error.message : String(error) });
    }
  }

  let workspaceChanged = false;
  if (options.cleanWorkspace !== false) {
    const record = await readWorkspaceRecord(root);
    if (record !== undefined) {
      // 归档集合按情形处理：正常删除时保留（这一行就是靠它被「隐藏已归档」挡在默认
      // 视图外，「全部显示」里那一条是刻意留的）；清理残留时必须移除，否则那条空壳
      // 会一直挂在「全部显示」里。
      if (stripWorkspaceRecord(record, ids, { keepArchived: planValue.missing !== true })) {
        try {
          await writeFileAtomic(join(root, 'storages', 'workspace.json'), JSON.stringify(record));
          workspaceChanged = true;
          removed.push({ kind: 'workspace-record', ids });
        } catch (error) {
          failures.push({ kind: 'workspace-record', error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  return { removed, failures, workspaceChanged, ids };
}
