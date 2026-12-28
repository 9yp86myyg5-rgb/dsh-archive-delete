# dsh-archive-delete

在 DeepSeek Harness 的会话行菜单里加一项「彻底删除会话」，确认后相关内容会彻底删除。内置的归档只是在列表中隐藏：会话仍在列表中，日志、投影缓存、工作区记录全留着，可以再恢复。这个插件做的是真删，也对归档会话有效。

## 用法

在左侧边栏的会话行上点 `⋯`（或右键），菜单里选「彻底删除会话」。弹出的确认框会列出这次要删什么：会话数、是否含子代理、日志大小、投影缓存大小、所在工作区。确认后执行。

也可以删掉一条「磁盘已删、界面上还在」的残留行：这种行点删除会走「清理残留记录」，只清归档记录里的那个 id，不动任何文件。

## 删掉什么

| 位置                                                                             | 处理               |
| -------------------------------------------------------------------------------- | ------------------ |
| `~/.dsh/sessions/<工作区目录>/<会话id>/`（`session.v4.jsonl.zstd` 及同目录文件） | 删除               |
| `~/.dsh/storages/session_projcache/sessions/<会话id>.json`                       | 删除               |
| `~/.dsh/storages/workspace.json` 的工作区成员表、置顶集合                        | 摘掉该 id          |
| `~/.dsh/storages/workspace.json` 的归档集合                                      | 保留（见下）       |
| 下属子代理会话（`header.parentSession` 指向它、`origin: "subagent"`）            | 一并删除，先子后父 |

### 运行中的会话

先走宿主官方的 `archiveSession(sessionId, { stopActivity: true })`，与用户点「停止」是同一条路径：在跑的 turn、子代理、定时任务都会停下，然后再删。

### 界面表现

- 删除时该会话进入归档状态，默认视图（视图选项「隐藏已归档」）不再显示它；
- 「全部显示（含已归档）」里会保留这一条记录，重启宿主后消失——归档集合是有意留着的，撤掉反而会让已删会话回到默认列表；
- 删除不触发整页重载，界面不会闪。若删的正是当前打开的会话，会提示换一个会话继续。

## 安装

```sh
# 本地目录
dsh plugin --profile desktop add <本插件目录>

# 或从 npm
dsh plugin --profile desktop add dsh-archive-delete
```

装完重启宿主。

## 卸载

```sh
dsh plugin --profile desktop remove dsh-archive-delete
```

卸载不会恢复已删数据。

## 边界

- 会话 id 必须形如 `session-<uuid>`，其它输入直接拒绝；
- 只处理 `~/.dsh`（`DSH_HOME` 可覆盖）下面的会话数据，不碰任何其它文件；
- 磁盘上已经不存在、记录里也没有的 id，`plan` 返回 `missing` 而不是报错，界面上给出「清理残留记录」；
- 删除不可恢复，不做回收站。

## 开发

```sh
npm test        # node --test，跑 lib/engine.js 的行为测试
```

三个文件：

- `lib/engine.js`：纯 Node 的删除引擎（`plan` 出清单，`apply` 按清单删），不依赖宿主，可单测；
- `lib/index.js`：宿主半，注册 `/__dsh-archive-delete/{plan,delete}` 两条路由，接工作区注册表；
- `lib/client.js`：客户端半，注册菜单项、画确认框、发请求。

## 许可

MIT。
