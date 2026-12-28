/**
 * dsh-archive-delete 浏览器半（客户端插件）。
 *
 * 在会话行的 ⋯ 菜单（与右键同一套）里加一项「彻底删除会话」：
 * 点击后先向宿主要一份删除清单（plan），弹二次确认把清单摆清楚，确认再执行。
 *
 * 这个文件不是普通 ESM：DSH 用 `window.__ModuleLoader__.load({id, factory})` 加载
 * 客户端产物，factory 收到的 require 只解析宿主注入的模块。这里不写 JSX、不打包。
 */
window.__ModuleLoader__.load({ id: "dsh-archive-delete", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;

var NS = "session-delete";
var PLAN_PATH = "/__dsh-archive-delete/plan";
var DELETE_PATH = "/__dsh-archive-delete/delete";

/** 早期版本（0.1.0）用本地名单注入样式来隐藏已删行，这个键现在没人读，装上就清一次。 */
var LEGACY_HIDDEN_KEY = "dsh-session-delete:purged";

var CSS = [
  ".sd-mask{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.42)}",
  ".sd-dialog{box-sizing:border-box;width:min(520px,calc(100vw - 48px));max-height:calc(100vh - 96px);overflow:auto;border-radius:14px;padding:18px 20px;display:flex;flex-direction:column;gap:14px;background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-label-primary,#1f2329);box-shadow:0 12px 48px rgba(0,0,0,.35);font-size:13px;line-height:1.6}",
  ".sd-title{margin:0;font-size:16px;font-weight:600}",
  ".sd-sub{margin:0;color:var(--dsw-alias-label-secondary,#646a73)}",
  ".sd-card{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}",
  ".sd-row{display:flex;justify-content:space-between;gap:12px}",
  ".sd-k{color:var(--dsw-alias-label-secondary,#646a73)}",
  ".sd-v{font-variant-numeric:tabular-nums;font-weight:500;text-align:right;word-break:break-all}",
  ".sd-list{margin:0;padding-left:18px;color:var(--dsw-alias-label-secondary,#646a73);font-size:12px}",
  ".sd-warn{margin:0;color:#b3261e}",
  ".sd-actions{display:flex;justify-content:flex-end;gap:10px}",
  ".sd-btn{font:inherit;border-radius:8px;padding:7px 14px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16));background:transparent;color:inherit;cursor:pointer}",
  ".sd-btn:disabled{opacity:.55;cursor:not-allowed}",
  ".sd-btn-danger{border-color:#b3261e;background:#b3261e;color:#fff}",
  ".sd-status{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,#646a73);min-height:16px}",
].join("\n");

function injectStyles() {
  var key = NS + "/client.css";
  if (document.querySelector('style[data-plugin-css="' + key + '"]')) return;
  var style = document.createElement("style");
  style.dataset.plugin = NS;
  style.dataset.pluginCss = key;
  style.textContent = CSS;
  document.head.appendChild(style);
}

function post(path, body) {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
    cache: "no-store",
    credentials: "include",
  }).then(function (res) {
    return res.json().then(function (json) { return { status: res.status, body: json }; });
  });
}

function formatBytes(n) {
  var v = typeof n === "number" ? n : 0;
  if (v < 1024) return v + " B";
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + " KB";
  return (v / 1024 / 1024).toFixed(1) + " MB";
}

/** 二次确认弹窗。resolve(true) 表示用户点了「彻底删除」。 */
function confirmDialog(headline, plan) {
  return new Promise(function (resolve) {
    var missing = plan.missing === true;
    var mask = document.createElement("div");
    mask.className = "sd-mask";

    var dialog = document.createElement("div");
    dialog.className = "sd-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");

    var title = document.createElement("h2");
    title.className = "sd-title";
    title.textContent = missing ? "清理残留记录" : "彻底删除会话";

    var sub = document.createElement("p");
    sub.className = "sd-sub";
    sub.textContent = headline;

    var card = document.createElement("div");
    card.className = "sd-card";

    function row(k, v) {
      var line = document.createElement("div");
      line.className = "sd-row";
      var kk = document.createElement("span"); kk.className = "sd-k"; kk.textContent = k;
      var vv = document.createElement("span"); vv.className = "sd-v"; vv.textContent = v;
      line.appendChild(kk); line.appendChild(vv);
      card.appendChild(line);
    }

    if (missing) {
      row("磁盘数据", "已不存在（此前的删除已完成）");
      row("剩余内容", plan.summary.known ? "会话列表索引与归档记录里的这一条 id" : "会话列表索引里的这一条 id");
      row("工作区", plan.summary.workspaces.length > 0 ? plan.summary.workspaces.join("、") : "未分组（不在任何工作区记录里）");
    } else {
      row("会话数（含子代理）", String(plan.summary.sessions) + " 个");
      if (plan.summary.subagents > 0) row("其中子代理会话", String(plan.summary.subagents) + " 个");
      row("会话日志", formatBytes(plan.summary.logBytes));
      row("投影缓存", formatBytes(plan.summary.cacheBytes));
      row("工作区", plan.summary.workspaces.length > 0 ? plan.summary.workspaces.join("、") : "未分组（不在任何工作区记录里）");
    }

    if (plan.tree.length > 0) {
      var list = document.createElement("ul");
      list.className = "sd-list";
      plan.tree.slice(0, 8).forEach(function (item) {
        var li = document.createElement("li");
        li.textContent = item.id + (item.depth > 0 ? "（子代理）" : "");
        list.appendChild(li);
      });
      if (plan.tree.length > 8) {
        var more = document.createElement("li");
        more.textContent = "…… 另有 " + (plan.tree.length - 8) + " 个";
        list.appendChild(more);
      }
      card.appendChild(list);
    }

    var warn = document.createElement("p");
    warn.className = "sd-warn";
    warn.textContent = missing
      ? "这条会话的数据此前已经删除，剩下的只是归档记录里的一个 id（它正是「全部显示」里那行空壳的来源）。清掉它不会动任何现存文件。"
      : "删除不可恢复：日志、投影缓存、工作区记录都会永久清掉" +
        (plan.summary.subagents > 0 ? "，下属子代理会话一并删除" : "") + "。";

    var status = document.createElement("p");
    status.className = "sd-status";

    var actions = document.createElement("div");
    actions.className = "sd-actions";
    var cancel = document.createElement("button");
    cancel.className = "sd-btn";
    cancel.type = "button";
    cancel.textContent = "取消";
    var danger = document.createElement("button");
    danger.className = "sd-btn sd-btn-danger";
    danger.type = "button";
    danger.textContent = "彻底删除";
    actions.appendChild(cancel);
    actions.appendChild(danger);

    dialog.appendChild(title);
    dialog.appendChild(sub);
    dialog.appendChild(card);
    dialog.appendChild(warn);
    dialog.appendChild(status);
    dialog.appendChild(actions);
    mask.appendChild(dialog);

    function close(value) {
      document.removeEventListener("keydown", onKey, true);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      resolve(value);
    }
    function onKey(event) {
      if (event.key === "Escape") { event.stopPropagation(); close(false); }
    }
    document.addEventListener("keydown", onKey, true);
    cancel.addEventListener("click", function () { close(false); });
    mask.addEventListener("click", function (event) { if (event.target === mask) close(false); });
    danger.addEventListener("click", function () { close(true); });

    (document.body || document.documentElement).appendChild(mask);
    danger.focus();
  });
}

/**
 * 这一行是不是当前打开的那一行（侧栏 treeitem 的 aria-selected）。
 *
 * 只用来在删掉当前会话后提醒一句「换个会话继续」，不参与删除本身。
 */
function rowIsOpen(sessionId) {
  try {
    var row = document.querySelector('[data-row-key="session:' + sessionId + '"]');
    return row !== null && row.getAttribute("aria-selected") === "true";
  } catch (error) {
    return false;
  }
}

function runDelete(ctx, target) {
  var sessionId = target && target.sessionId;
  var headline = "会话：" + ((target && target.displayTitle) || sessionId || "未知");
  if (!sessionId) {
    ctx.contextMenus.notify("没有取到会话 id，无法删除", false);
    return;
  }
  post(PLAN_PATH, { sessionId: sessionId }).then(function (res) {
    if (!res.body || res.body.ok !== true) {
      ctx.contextMenus.notify("读取删除清单失败：" + ((res.body && res.body.error) || ("HTTP " + res.status)), false);
      return;
    }
    return confirmDialog(headline, res.body.plan).then(function (confirmed) {
      if (confirmed !== true) return;
      return post(DELETE_PATH, { sessionId: sessionId }).then(function (done) {
        var body = done.body || {};
        if (body.ok === true) {
          var wasOpen = rowIsOpen(sessionId);
          var text;
          if (body.missing === true) {
            text = "已清掉这条残留记录（会话数据此前已删除" +
              (body.unarchived ? "，归档标记已撤销" : "") + "）" +
              (body.stopError ? "；记录清理异常：" + body.stopError : "");
          } else {
            text = "已删除 " + (body.plan ? body.plan.sessions : 1) + " 个会话" +
              (body.plan && body.plan.subagents > 0 ? "（含 " + body.plan.subagents + " 个子代理）" : "") +
              (body.stopped ? "，先停了在跑的任务" : "") +
              (body.unarchived ? "，归档标记已撤销" : "") +
              (body.stopError ? "；未能先停任务：" + body.stopError : "");
          }
          ctx.contextMenus.notify(text, true);
          if (wasOpen) {
            ctx.contextMenus.notify("当前打开的正是这个会话，点「新建会话」继续", true);
          }
        } else {
          var reason = body.error || (body.failures && body.failures.length > 0 ? body.failures[0].error : "未知原因");
          ctx.contextMenus.notify("删除未完成：" + reason, false);
        }
      });
    });
  }).catch(function (error) {
    ctx.contextMenus.notify("删除请求失败：" + (error && error.message ? error.message : String(error)), false);
  });
}

function apply(ctx) {
  injectStyles();
  try {
    window.localStorage.removeItem(LEGACY_HIDDEN_KEY);
  } catch (error) {
    // 清不掉也不影响功能
  }
  ctx.effect(function () {
    return ctx.contextMenus.register({
      id: "session.delete",
      target: "session",
      order: 700,
      resolve: function (target) {
        if (!target || !target.sessionId) return [];
        return [{
          id: "purge",
          label: "彻底删除会话",
          separatorBefore: true,
          run: function () { runDelete(ctx, target); },
        }];
      },
    });
  }, "archive-delete: 会话行菜单项");
}

module.exports = { name: NS, inject: ["contextMenus"], apply: apply };
return module.exports; }, meta: () => ({ stylesheets: {} }) });
