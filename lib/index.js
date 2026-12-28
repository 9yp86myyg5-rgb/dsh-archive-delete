/**
 * dsh-archive-delete 入口（Host 半）。
 *
 * 1. 注册两条 HTTP 路由（plan / delete）。官方自定义 RPC 需要代码生成的 descriptor，
 *    手写插件用不上，所以走宿主 WebServer 的具名路由；桌面版渲染进程的 fetch 经
 *    IPC 桥接落到同一张路由表上。
 * 2. delete 先用工作区注册表归档并停掉在跑的工作（archiveSession 的 stopActivity，
 *    与用户点「停止」同一条路径）。
 * 3. 再交给 engine 删日志目录、投影缓存与工作区记录。
 *
 * @module dsh-archive-delete
 */
import * as engine from './engine.js';

export const name = 'session-delete';

const BASE = '/__dsh-archive-delete';
const PLAN_PATH = `${BASE}/plan`;
const DELETE_PATH = `${BASE}/delete`;

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  return text.trim() === '' ? {} : JSON.parse(text);
}

/**
 * 取宿主的工作区注册表。
 *
 * cordis 里服务必须先声明依赖才可读，所以这里单独开一个只依赖 workspaceRegistry
 * 的作用域把它接住，填进闭包变量；路由那边只依赖 webServer，两边互不牵连 ——
 * 注册表万一不可用，删除照样能做，只是不先停任务、不写归档墓碑。
 */
function bindWorkspaceRegistry(ctx, holder) {
  ctx.inject(['workspaceRegistry'], (scoped) => {
    try {
      holder.current = scoped.workspaceRegistry;
    } catch {
      holder.current = undefined;
    }
    scoped.effect(() => () => { holder.current = undefined; }, 'session-delete: 注册表引用');
  });
}

export function apply(ctx) {
  const holder = { current: undefined };
  bindWorkspaceRegistry(ctx, holder);

  ctx.inject(['webServer'], (scoped) => {
    const logger = scoped.logger;
    const workspaceRegistryOf = () => holder.current;

    const planHandler = async (req, res) => {
      try {
        const body = await readJsonBody(req);
        const sessionId = body.sessionId;
        const value = await engine.plan(engine.defaultDshRoot(), sessionId);
        json(res, 200, { ok: true, plan: value });
      } catch (error) {
        json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };

    const deleteHandler = async (req, res) => {
      try {
        const body = await readJsonBody(req);
        const sessionId = body.sessionId;
        const root = engine.defaultDshRoot();
        // 重新扫描一次：清单可能是在菜单打开时生成的，磁盘已经变了。
        const planValue = await engine.plan(root, sessionId);
        const registry = workspaceRegistryOf();

        let stopped = false;
        let stopError;
        let unarchived = false;

        if (planValue.missing === true) {
          // 残留行：磁盘上早已没有这个会话，只剩列表与归档记录里的一个 id。
          // 这里唯一要做的是撤掉那条归档 id —— 它就是「全部显示」里空壳的来源。
          if (registry !== undefined) {
            try {
              await registry.unarchiveSession(sessionId);
              unarchived = true;
            } catch (error) {
              stopError = error instanceof Error ? error.message : String(error);
            }
          }
        } else if (registry !== undefined) {
          // 正常会话：先归档（与用户点「停止」同一条路径），归档同时停掉在跑的工作。
          // 归档状态刻意保留下来，默认视图（隐藏已归档）就看不到这一行了。
          try {
            await registry.archiveSession(sessionId, { stopActivity: true });
            stopped = true;
          } catch (error) {
            stopError = error instanceof Error ? error.message : String(error);
          }
        }

        // 再删盘 + 摘工作区记录（成员、置顶；归档集合见 engine.apply 的说明）。
        const result = await engine.apply(root, planValue);

        logger?.info?.(`session-delete: 处理 ${sessionId}，missing=${planValue.missing === true}，条目 ${result.ids.length} 个，失败 ${result.failures.length} 项，撤墓碑=${unarchived}`);

        json(res, 200, {
          ok: result.failures.length === 0,
          missing: planValue.missing === true,
          unarchived,
          stopped,
          stopError,
          plan: planValue.summary,
          removed: result.removed,
          failures: result.failures,
          workspaceChanged: result.workspaceChanged,
        });
      } catch (error) {
        json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    };

    scoped.effect(() => {
      const disposers = [
        scoped.webServer.register({ kind: 'exact', path: PLAN_PATH, auth: 'anonymous', handler: planHandler }),
        scoped.webServer.register({ kind: 'exact', path: DELETE_PATH, auth: 'anonymous', handler: deleteHandler }),
      ];
      return () => {
        for (const dispose of disposers) {
          try {
            dispose();
          } catch {
            // 注销失败不影响其它路由
          }
        }
      };
    });

    logger?.info?.(`session-delete: 路由已注册 ${BASE}/{plan,delete}`);
  });
}
