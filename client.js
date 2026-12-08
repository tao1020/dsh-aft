/**
 * AFT dashboard for the DSH web client.
 *
 * Three slots share one panel: a Settings section, a sidebar entry and a
 * standalone `main` surface. The panel is a pure read view over
 * `/api/dsh-aft`: it polls `status` every three seconds and can trigger one
 * `selftest`. Styles live in the module's `meta().stylesheets`, so this file
 * never touches the DOM, and every colour comes from a `--dsw-alias-*` token.
 */

(function () {
  const NS = "aft";
  const EXPECTED_TOOLS = 5;
  const POLL_MS = 3000;
  const RECENT_LIMIT = 20;
  const ROUTE = "/api/dsh-aft";

  const DICT = {
    zh: {
      "panel.title": "AFT",
      "panel.subtitle": "代码结构工具的加载状态、进程池与最近调用。",
      "badge.plugin": "插件",
      "badge.plugin.loaded": "已加载",
      "badge.plugin.failed": "加载失败",
      "badge.tools": "工具",
      "badge.tools.count": "{registered}/{total} 已注册",
      "badge.binary": "二进制",
      "badge.binary.foundWith": "{version} 已找到",
      "badge.binary.found": "已找到",
      "badge.binary.missing": "未找到",
      "stat.tools": "已注册工具",
      "stat.processes": "进程池进程",
      "stat.calls": "总调用",
      "stat.failures": "失败",
      "section.tools": "工具清单",
      "section.tools.note": "每个工具的调用次数与最近一次状态。",
      "section.pool": "进程池",
      "section.pool.note": "每个项目根目录一个 AFT 进程。",
      "section.recent": "最近调用",
      "section.recent.note": "最多显示 20 条。",
      "table.name": "名称",
      "table.description": "描述",
      "table.lastCall": "最近调用",
      "table.status": "最近状态",
      "table.root": "项目根目录",
      "table.pid": "进程号",
      "table.startedAt": "启动时间",
      "table.calls": "调用",
      "table.failures": "失败",
      "table.lastError": "最近错误",
      "table.time": "时间",
      "table.tool": "工具",
      "table.ms": "耗时",
      "table.code": "错误码",
      "status.ok": "成功",
      "status.fail": "失败",
      "pool.exited": "已退出",
      "pool.empty": "还没有为任何项目根目录启动进程。",
      "tools.empty": "没有注册任何工具。",
      "recent.empty": "还没有调用记录。",
      "action.selftest": "自检",
      "action.refresh": "刷新",
      "action.running": "执行中…",
      "selftest.title": "自检结果",
      "selftest.ok": "通过",
      "selftest.fail": "未通过",
      "selftest.ms": "{ms} ms",
      "selftest.empty": "AFT 没有返回文本。",
      "selftest.code": "错误码：{code}",
      "error.title": "无法读取 AFT 状态",
      "error.http": "HTTP {status}：{message}",
      "error.network": "请求失败：{message}",
      "loading": "正在读取状态…",
      "empty.none": "—",
      "never": "从未",
    },
    en: {
      "panel.title": "AFT",
      "panel.subtitle": "Load state, process pool and recent calls for the AFT code-structure tools.",
      "badge.plugin": "Plugin",
      "badge.plugin.loaded": "loaded",
      "badge.plugin.failed": "failed",
      "badge.tools": "Tools",
      "badge.tools.count": "{registered}/{total} registered",
      "badge.binary": "Binary",
      "badge.binary.foundWith": "{version} found",
      "badge.binary.found": "found",
      "badge.binary.missing": "not found",
      "stat.tools": "Registered tools",
      "stat.processes": "Pool processes",
      "stat.calls": "Total calls",
      "stat.failures": "Failures",
      "section.tools": "Tools",
      "section.tools.note": "Call counts and the last outcome per tool.",
      "section.pool": "Process pool",
      "section.pool.note": "One AFT process per project root.",
      "section.recent": "Recent calls",
      "section.recent.note": "At most 20 entries.",
      "table.name": "Name",
      "table.description": "Description",
      "table.lastCall": "Last call",
      "table.status": "Last status",
      "table.root": "Project root",
      "table.pid": "PID",
      "table.startedAt": "Started",
      "table.calls": "Calls",
      "table.failures": "Failures",
      "table.lastError": "Last error",
      "table.time": "Time",
      "table.tool": "Tool",
      "table.ms": "Duration",
      "table.code": "Code",
      "status.ok": "ok",
      "status.fail": "fail",
      "pool.exited": "exited",
      "pool.empty": "No process has been started for any project root yet.",
      "tools.empty": "No tools are registered.",
      "recent.empty": "No calls have been recorded yet.",
      "action.selftest": "Self-test",
      "action.refresh": "Refresh",
      "action.running": "Running…",
      "selftest.title": "Self-test result",
      "selftest.ok": "passed",
      "selftest.fail": "failed",
      "selftest.ms": "{ms} ms",
      "selftest.empty": "AFT returned no text.",
      "selftest.code": "Code: {code}",
      "error.title": "Cannot read AFT status",
      "error.http": "HTTP {status}: {message}",
      "error.network": "Request failed: {message}",
      "loading": "Reading status…",
      "empty.none": "—",
      "never": "never",
    },
  };

  const CSS = `
.aft-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 1080px;
  margin: 0 auto;
  padding: 22px 24px 44px;
  color: var(--dsw-alias-label-primary);
  font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}
.aft-root, .aft-root * { box-sizing: border-box; }
.aft-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base));
}
.aft-hero-main { display: flex; flex-direction: column; gap: 6px; min-width: 220px; }
.aft-title { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: .01em; }
.aft-subtitle { margin: 0; color: var(--dsw-alias-label-secondary); }
.aft-badges { display: flex; flex-wrap: wrap; gap: 8px; }
.aft-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  white-space: nowrap;
}
.aft-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--dsw-alias-label-caption);
}
.aft-dot[data-on="true"] { background: var(--dsw-alias-state-success-primary); }
.aft-dot[data-on="false"] { background: var(--dsw-alias-state-error-primary); }
.aft-badge-label { color: var(--dsw-alias-label-secondary); }
.aft-badge-value { font-weight: 600; }
.aft-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 720px) { .aft-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.aft-stat {
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base));
}
.aft-stat-label { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.aft-stat-value { margin-top: 2px; font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.aft-section {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 14px;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base));
  overflow: hidden;
}
.aft-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.aft-section-title { margin: 0; font-size: 13px; font-weight: 600; }
.aft-section-note { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.aft-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.aft-table th {
  padding: 8px 12px;
  text-align: left;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  white-space: nowrap;
}
.aft-table td { padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: top; }
.aft-table tr:last-child td { border-bottom: 0; }
.aft-table tbody tr:hover td { background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent); }
.aft-code { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace; font-size: 12px; }
.aft-muted { color: var(--dsw-alias-label-tertiary); }
.aft-ok { color: var(--dsw-alias-state-success-primary); }
.aft-fail { color: var(--dsw-alias-state-error-primary); }
.aft-truncate { display: block; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.aft-empty { padding: 18px 14px; color: var(--dsw-alias-label-tertiary); text-align: center; }
.aft-error-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
}
.aft-error-text { color: var(--dsw-alias-label-primary); word-break: break-word; }
.aft-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.aft-btn {
  appearance: none;
  padding: 6px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
.aft-btn:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l3);
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
}
.aft-btn:disabled { opacity: .55; cursor: default; }
.aft-btn[data-primary="true"] {
  color: var(--dsw-alias-label-on-color, var(--dsw-alias-bg-base));
  background: var(--dsw-alias-state-business-primary);
  border-color: var(--dsw-alias-state-business-primary);
}
.aft-btn[data-primary="true"]:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 88%, var(--dsw-alias-label-primary));
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 88%, var(--dsw-alias-label-primary));
}
.aft-selftest {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-base);
}
.aft-selftest-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.aft-pill {
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-state-success-primary);
  border-radius: 999px;
  color: var(--dsw-alias-state-success-primary);
  font-size: 12px;
}
.aft-pill[data-on="false"] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.aft-side-icon { color: var(--dsw-alias-label-secondary); }
`;

  function fallbackT(key, params) {
    const template = DICT.en[key] ?? key;
    return interpolate(template, params);
  }

  function interpolate(template, params) {
    if (!params) return template;
    return String(template).replace(/\{(\w+)\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    );
  }

  /** POST one dashboard method and unwrap `{ok, value}`; throws a readable error. */
  async function post(method, payload) {
    let response;
    try {
      response = await fetch(ROUTE, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, ...(payload || {}) }),
      });
    } catch (cause) {
      const failure = new Error(cause && cause.message ? cause.message : "network error");
      failure.status = 0;
      throw failure;
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok || !body || body.ok !== true) {
      const upstream = body && body.error ? body.error : null;
      const message = upstream && upstream.message ? upstream.message : "HTTP " + response.status;
      const failure = new Error(message);
      failure.status = response.status;
      if (upstream && upstream.code) failure.code = upstream.code;
      throw failure;
    }
    return body.value;
  }

  function formatError(t, error) {
    const status = error && typeof error.status === "number" ? error.status : 0;
    const message = error && error.message ? error.message : "";
    return status ? t("error.http", { status, message }) : t("error.network", { message });
  }

  function timeOf(value, t) {
    if (!Number.isFinite(value)) return t("never");
    return new Date(value).toLocaleString();
  }

  function durationOf(value) {
    return Number.isFinite(value) ? value + " ms" : "—";
  }

  function firstLine(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return "";
    const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean);
    return line || "";
  }

  function badge(label, value, on) {
    return h(
      "span",
      { className: "aft-badge", "data-on": on ? "true" : "false" },
      h("span", { className: "aft-dot", "data-on": on ? "true" : "false", "aria-hidden": "true" }),
      h("span", { className: "aft-badge-label" }, label),
      h("span", { className: "aft-badge-value" }, value),
    );
  }

  function statCard(label, value) {
    return h(
      "div",
      { className: "aft-stat" },
      h("div", { className: "aft-stat-label" }, label),
      h("div", { className: "aft-stat-value" }, String(value)),
    );
  }

  function section(title, note, body) {
    return h(
      "section",
      { className: "aft-section" },
      h(
        "div",
        { className: "aft-section-head" },
        h("h2", { className: "aft-section-title" }, title),
        note ? h("span", { className: "aft-section-note" }, note) : null,
      ),
      body,
    );
  }

  function emptyRow(t, columns, message) {
    return h(
      "tbody",
      null,
      h("tr", null, h("td", { className: "aft-empty", colSpan: columns }, message)),
    );
  }

  function statusCell(t, record) {
    if (!record || typeof record.lastOk !== "boolean") return h("span", { className: "aft-muted" }, t("empty.none"));
    if (record.lastOk) return h("span", { className: "aft-ok" }, t("status.ok"));
    return h("span", { className: "aft-fail" }, record.lastCode || t("status.fail"));
  }

  function Panel(props) {
    const t = typeof props.t === "function" ? props.t : fallbackT;
    const alive = useRef(true);
    const rpcRef = useRef(typeof props.rpc === "function" ? props.rpc : post);
    rpcRef.current = typeof props.rpc === "function" ? props.rpc : post;
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(null);
    const [selftest, setSelftest] = useState(null);

    // `inject` hands out a fresh object per render; going through a ref keeps
    // the polling effect (below) from restarting on every render.
    const call = useCallback((method, payload) => rpcRef.current(method, payload), []);

    const load = useCallback(
      async (quiet) => {
        if (!quiet) setBusy("refresh");
        try {
          const next = await call("status");
          if (!alive.current) return;
          setData(next);
          setError(null);
        } catch (failure) {
          if (!alive.current) return;
          setError(failure);
        } finally {
          if (alive.current && !quiet) setBusy(null);
        }
      },
      [call],
    );

    useEffect(() => {
      alive.current = true;
      load(false);
      const timer = setInterval(() => load(true), POLL_MS);
      return () => {
        alive.current = false;
        clearInterval(timer);
      };
    }, [load]);

    const runSelftest = useCallback(async () => {
      setBusy("selftest");
      try {
        const value = await call("selftest");
        if (alive.current) setSelftest(value || { ok: false, text: "", ms: null, code: null, message: null });
      } catch (failure) {
        if (alive.current) {
          setSelftest({
            ok: false,
            ms: null,
            text: "",
            code: (failure && failure.code) || (failure && failure.status ? "HTTP " + failure.status : "error"),
            message: failure && failure.message ? failure.message : String(failure),
          });
        }
      } finally {
        if (alive.current) setBusy(null);
      }
    }, [call]);

    if (!data) {
      return h(
        "div",
        { className: "aft-root" },
        h(
          "header",
          { className: "aft-hero" },
          h(
            "div",
            { className: "aft-hero-main" },
            h("h1", { className: "aft-title" }, t("panel.title")),
            h("p", { className: "aft-subtitle" }, t("panel.subtitle")),
          ),
          error
            ? h("div", { className: "aft-badges" }, badge(t("badge.plugin"), t("badge.plugin.failed"), false))
            : null,
        ),
        error
          ? h(
              "div",
              { className: "aft-error-card" },
              h("div", { className: "aft-section-title" }, t("error.title")),
              h("div", { className: "aft-error-text" }, formatError(t, error)),
              h(
                "div",
                { className: "aft-actions" },
                h(
                  "button",
                  { className: "aft-btn", type: "button", onClick: () => load(false) },
                  t("action.refresh"),
                ),
              ),
            )
          : h("div", { className: "aft-empty" }, t("loading")),
      );
    }

    const plugin = data.plugin || {};
    const tools = Array.isArray(plugin.tools) ? plugin.tools : [];
    const binary = data.binary || {};
    const pool = data.pool || { total: 0, roots: [] };
    const roots = Array.isArray(pool.roots) ? pool.roots : [];
    const stats = data.stats || { total: 0, failures: 0, recent: [] };
    const recent = Array.isArray(stats.recent) ? stats.recent.slice(0, RECENT_LIMIT) : [];
    const toolCount = Number.isInteger(plugin.toolCount) ? plugin.toolCount : tools.length;
    const toolsOk = toolCount >= EXPECTED_TOOLS;
    const binaryFound = binary.found === true;
    const binaryLabel = binaryFound
      ? binary.version
        ? t("badge.binary.foundWith", { version: binary.version })
        : t("badge.binary.found")
      : t("badge.binary.missing");

    const hero = h(
      "header",
      { className: "aft-hero" },
      h(
        "div",
        { className: "aft-hero-main" },
        h("h1", { className: "aft-title" }, t("panel.title")),
        h("p", { className: "aft-subtitle" }, t("panel.subtitle")),
      ),
      h(
        "div",
        { className: "aft-badges" },
        badge(t("badge.plugin"), t("badge.plugin.loaded"), true),
        badge(
          t("badge.tools"),
          t("badge.tools.count", { registered: toolCount, total: EXPECTED_TOOLS }),
          toolsOk,
        ),
        badge(t("badge.binary"), binaryLabel, binaryFound),
      ),
    );

    const errorBanner = error
      ? h(
          "div",
          { className: "aft-error-card" },
          h("div", { className: "aft-section-title" }, t("error.title")),
          h("div", { className: "aft-error-text" }, formatError(t, error)),
          h(
            "div",
            { className: "aft-actions" },
            h(
              "button",
              { className: "aft-btn", type: "button", onClick: () => load(false), disabled: busy === "refresh" },
              t("action.refresh"),
            ),
          ),
        )
      : null;

    const statRow = h(
      "div",
      { className: "aft-stats" },
      statCard(t("stat.tools"), toolCount),
      statCard(t("stat.processes"), Number.isFinite(pool.total) ? pool.total : roots.length),
      statCard(t("stat.calls"), Number.isFinite(stats.total) ? stats.total : 0),
      statCard(t("stat.failures"), Number.isFinite(stats.failures) ? stats.failures : 0),
    );

    const toolsTable = section(
      t("section.tools"),
      t("section.tools.note"),
      h(
        "table",
        { className: "aft-table" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("th", null, t("table.name")),
            h("th", null, t("table.description")),
            h("th", null, t("table.lastCall")),
            h("th", null, t("table.status")),
            h("th", null, t("table.calls")),
          ),
        ),
        tools.length === 0
          ? emptyRow(t, 5, t("tools.empty"))
          : h(
              "tbody",
              null,
              tools.map((tool) =>
                h(
                  "tr",
                  { key: tool.name },
                  h("td", null, h("span", { className: "aft-code" }, tool.name)),
                  h(
                    "td",
                    { className: "aft-muted" },
                    h("span", { className: "aft-truncate", title: tool.description || "" }, tool.description || t("empty.none")),
                  ),
                  h("td", { className: "aft-muted" }, timeOf(tool.lastAt, t)),
                  h("td", null, statusCell(t, tool)),
                  h("td", null, Number.isFinite(tool.calls) ? String(tool.calls) : "0"),
                ),
              ),
            ),
      ),
    );

    const poolTable = section(
      t("section.pool"),
      t("section.pool.note"),
      h(
        "table",
        { className: "aft-table" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("th", null, t("table.root")),
            h("th", null, t("table.pid")),
            h("th", null, t("table.startedAt")),
            h("th", null, t("table.lastCall")),
            h("th", null, t("table.calls")),
            h("th", null, t("table.failures")),
            h("th", null, t("table.lastError")),
          ),
        ),
        roots.length === 0
          ? emptyRow(t, 7, t("pool.empty"))
          : h(
              "tbody",
              null,
              roots.map((entry) =>
                h(
                  "tr",
                  { key: entry.root },
                  h("td", null, h("span", { className: "aft-code aft-truncate", title: entry.root }, entry.root || "—")),
                  h(
                    "td",
                    null,
                    Number.isInteger(entry.pid)
                      ? h("span", { className: "aft-code" }, String(entry.pid))
                      : h("span", { className: "aft-muted" }, t("pool.exited")),
                  ),
                  h("td", { className: "aft-muted" }, timeOf(entry.startedAt, t)),
                  h("td", { className: "aft-muted" }, timeOf(entry.lastCallAt, t)),
                  h("td", null, Number.isFinite(entry.calls) ? String(entry.calls) : "0"),
                  h(
                    "td",
                    null,
                    Number.isFinite(entry.failures) && entry.failures > 0
                      ? h("span", { className: "aft-fail" }, String(entry.failures))
                      : "0",
                  ),
                  h(
                    "td",
                    { className: "aft-muted" },
                    h("span", { className: "aft-truncate", title: entry.lastError || "" }, entry.lastError || t("empty.none")),
                  ),
                ),
              ),
            ),
      ),
    );

    const recentTable = section(
      t("section.recent"),
      t("section.recent.note"),
      h(
        "table",
        { className: "aft-table" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("th", null, t("table.time")),
            h("th", null, t("table.tool")),
            h("th", null, t("table.ms")),
            h("th", null, t("table.status")),
            h("th", null, t("table.code")),
          ),
        ),
        recent.length === 0
          ? emptyRow(t, 5, t("recent.empty"))
          : h(
              "tbody",
              null,
              recent.map((record, index) =>
                h(
                  "tr",
                  { key: String(record.at) + "-" + String(record.tool) + "-" + index },
                  h("td", { className: "aft-muted" }, timeOf(record.at, t)),
                  h("td", null, h("span", { className: "aft-code" }, record.tool || t("empty.none"))),
                  h("td", null, durationOf(record.ms)),
                  h(
                    "td",
                    null,
                    record.ok
                      ? h("span", { className: "aft-ok" }, t("status.ok"))
                      : h("span", { className: "aft-fail" }, t("status.fail")),
                  ),
                  h("td", { className: "aft-muted" }, record.code || t("empty.none")),
                ),
              ),
            ),
      ),
    );

    const actions = h(
      "div",
      { className: "aft-actions" },
      h(
        "button",
        {
          className: "aft-btn",
          type: "button",
          "data-primary": "true",
          onClick: runSelftest,
          disabled: busy === "selftest",
        },
        busy === "selftest" ? t("action.running") : t("action.selftest"),
      ),
      h(
        "button",
        { className: "aft-btn", type: "button", onClick: () => load(false), disabled: busy === "refresh" },
        t("action.refresh"),
      ),
    );

    const selftestCard = selftest
      ? h(
          "div",
          { className: "aft-selftest" },
          h(
            "div",
            { className: "aft-selftest-head" },
            h("span", { className: "aft-section-title" }, t("selftest.title")),
            h(
              "span",
              { className: "aft-pill", "data-on": selftest.ok ? "true" : "false" },
              selftest.ok ? t("selftest.ok") : t("selftest.fail"),
            ),
            Number.isFinite(selftest.ms) ? h("span", { className: "aft-muted" }, t("selftest.ms", { ms: selftest.ms })) : null,
          ),
          h("div", { className: "aft-error-text" }, firstLine(selftest.text) || t("selftest.empty")),
          selftest.code ? h("div", { className: "aft-muted" }, t("selftest.code", { code: selftest.code })) : null,
          selftest.message ? h("div", { className: "aft-error-text" }, selftest.message) : null,
        )
      : null;

    return h(
      "div",
      { className: "aft-root" },
      hero,
      errorBanner,
      statRow,
      toolsTable,
      poolTable,
      recentTable,
      selftestCard,
      actions,
    );
  }

  function SidePanelEntry(props) {
    const size = Number.isInteger(props?.size) ? props.size : 16;
    return h(
      "svg",
      {
        className: "aft-side-icon",
        viewBox: "0 0 16 16",
        width: size,
        height: size,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.4,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true",
      },
      h("path", { d: "M1.5 9h2.6l1.6-4.2 2.2 7.2 1.7-3.8h3.9" }),
    );
  }

  let React = null;
  let h = null;
  let useCallback = null;
  let useEffect = null;
  let useRef = null;
  let useState = null;

  window.__ModuleLoader__.load({
    id: "dsh-aft",
    factory(require) {
      React = require("react");
      h = React.createElement;
      useCallback = React.useCallback;
      useEffect = React.useEffect;
      useRef = React.useRef;
      useState = React.useState;

      return {
        // `locale` is declared, not probed: in a Cordis client an undeclared
        // service read throws, and that throw used to abort apply() before a
        // single slot was registered.
        inject: ["slots", "locale"],
        apply(ctx) {
          let t = fallbackT;
          try {
            ctx.effect(() => {
              const disposeZh = ctx.locale.register(NS, "zh", DICT.zh);
              const disposeEn = ctx.locale.register(NS, "en", DICT.en);
              return () => {
                disposeEn();
                disposeZh();
              };
            }, "dsh-aft: dictionaries");
            t = ctx.locale.bind(NS);
          } catch {
            // A locale service that cannot bind yet must not break boot.
            t = fallbackT;
          }

          const rpc = (method, payload) => post(method, payload);
          const inject = () => ({ rpc });
          const label = () => t("panel.title");

          // One rejected slot must not take the other two down with it.
          const register = (slot, options, component) => {
            try {
              ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, ...options }, component));
            } catch {
              /* the remaining slots still register */
            }
          };

          register("sidebar.panellist", { id: NS, order: 6, label }, SidePanelEntry);
          register("settings.section", { id: NS, order: 6, label, inject }, Panel);
          register("main", { key: NS, inject }, Panel);
        },
      };
    },
    meta: () => ({
      stylesheets: {
        "client.css": { text: () => CSS },
      },
    }),
  });
})();
