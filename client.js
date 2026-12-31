window.__ModuleLoader__.load({
  id: "dsh-agentdocs-tree",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;

    const MAX_BYTES = 12 * 1024;
    const LAYERS = ["system", "instruction", "routing", "experience", "workspace", "artifact", "tool"];
    const LAYER_LABELS = {
      system: "系统",
      instruction: "指令",
      routing: "路由",
      experience: "经验",
      workspace: "工作区",
      artifact: "产出",
      tool: "工具",
    };

    function normalize(text) {
      return String(text == null ? "" : text)
        .replace(/^\uFEFF/, "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .trim();
    }

    function bytesOf(text) {
      const s = normalize(text);
      try {
        return new TextEncoder().encode(s).length;
      } catch {
        try {
          return unescape(encodeURIComponent(s)).length;
        } catch {
          return s.length;
        }
      }
    }

    function shortSha(sha) {
      return typeof sha === "string" && sha.length > 0 ? sha.slice(0, 12) : "—";
    }

    function pad2(n) {
      return String(n).padStart(2, "0");
    }

    function formatMs(ms) {
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "—";
      const d = new Date(ms);
      return (
        d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " +
        pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds())
      );
    }

    function formatIso(iso) {
      if (typeof iso !== "string" || iso === "") return "尚无记录";
      const ms = Date.parse(iso);
      return Number.isFinite(ms) ? formatMs(ms) : iso;
    }

    function errorText(status, data) {
      const detail = data && typeof data.error === "string" && data.error !== "" ? data.error : "";
      const code = data && typeof data.code === "string" && data.code !== "" ? data.code : "";
      if (detail && code) return "HTTP " + status + "（" + code + "）：" + detail;
      if (detail) return "HTTP " + status + "：" + detail;
      if (code) return "HTTP " + status + "（" + code + "）";
      return "HTTP " + status;
    }

    async function fetchJson(url, options) {
      const res = await fetch(
        url,
        Object.assign({ cache: "no-store", credentials: "same-origin" }, options || {}),
      );
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      return { status: res.status, ok: res.ok, data: data };
    }

    const UI_CSS = [
      ".dah-root{display:flex;flex-direction:column;gap:14px;max-width:1080px}",
      ".dah-desc{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#6b6b6b)}",
      ".dah-title{margin:0;font-size:14px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary,#1f1f1f)}",
      ".dah-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 24px}",
      ".dah-item{font-size:13px;line-height:20px;min-width:0}",
      ".dah-label{color:var(--dsw-alias-label-secondary,#6b6b6b);margin-right:6px}",
      ".dah-value{color:var(--dsw-alias-label-primary,#1f1f1f);word-break:break-all}",
      ".dah-mono{font-family:ui-monospace,Consolas,monospace}",
      ".dah-textarea{width:100%;min-height:340px;box-sizing:border-box;resize:vertical;padding:10px 12px;border:1px solid var(--dsw-alias-border-primary,#d0d0d0);border-radius:8px;background:var(--dsw-alias-bg-primary,#fff);color:var(--dsw-alias-label-primary,#1f1f1f);font-size:13px;line-height:1.55;font-family:ui-monospace,Consolas,monospace}",
      ".dah-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
      ".dah-btn{padding:6px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-primary,#d0d0d0);background:var(--dsw-alias-bg-primary,#fff);color:var(--dsw-alias-label-primary,#1f1f1f);font-size:13px;line-height:20px;cursor:pointer}",
      ".dah-btn-primary{background:var(--dsw-alias-brand-primary,#339CFF);border-color:transparent;color:#fff}",
      ".dah-btn:disabled{opacity:.5;cursor:not-allowed}",
      ".dah-msg{padding:8px 10px;border-radius:6px;font-size:13px;line-height:20px;word-break:break-word}",
      ".dah-msg-ok{background:rgba(48,164,108,.12);color:#1d7a4d}",
      ".dah-msg-warn{background:rgba(214,150,40,.15);color:#8a5a00}",
      ".dah-msg-err{background:rgba(210,60,60,.12);color:#a32626}",
      ".dah-warn{color:#b45309}",
      ".dah-err{color:#a32626}",
      ".dah-ok{color:#1d7a4d}",
      ".dah-section{border-top:1px solid var(--dsw-alias-border-primary,#e5e5e5);padding-top:14px;display:flex;flex-direction:column;gap:10px}",
      ".dah-badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;line-height:18px;font-weight:500}",
      ".dah-badge-ok{background:rgba(48,164,108,.12);color:#1d7a4d}",
      ".dah-badge-err{background:rgba(210,60,60,.12);color:#a32626}",
      ".dah-badge-neutral{background:rgba(120,120,120,.12);color:var(--dsw-alias-label-secondary,#6b6b6b)}",
      ".dah-checks{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow:auto;border:1px solid var(--dsw-alias-border-primary,#e5e5e5);border-radius:8px;padding:8px 10px}",
      ".dah-check{font-size:12px;line-height:18px;word-break:break-word}",
      ".dah-chips{display:flex;flex-wrap:wrap;gap:6px}",
      ".dah-chip{font-size:12px;line-height:18px;padding:2px 8px;border-radius:10px;background:rgba(120,120,120,.1);color:var(--dsw-alias-label-secondary,#555)}",
      ".dah-input,.dah-select{padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-primary,#d0d0d0);background:var(--dsw-alias-bg-primary,#fff);color:var(--dsw-alias-label-primary,#1f1f1f);font-size:13px;line-height:20px}",
      ".dah-input{min-width:220px;flex:1}",
      ".dah-scroll{overflow:auto;max-height:460px;border:1px solid var(--dsw-alias-border-primary,#e5e5e5);border-radius:8px}",
      ".dah-docs{font-size:12px;line-height:18px;border-collapse:collapse;width:100%}",
      ".dah-docs th{text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary,#6b6b6b);padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-primary,#e5e5e5);white-space:nowrap;position:sticky;top:0;background:var(--dsw-alias-bg-primary,#fff)}",
      ".dah-docs td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-primary,#f0f0f0);vertical-align:top;word-break:break-all}",
    ].join("\n");

    function injectUiCss() {
      if (typeof document === "undefined" || document.getElementById("dsh-agentdocs-tree-ui-css")) return;
      const el = document.createElement("style");
      el.id = "dsh-agentdocs-tree-ui-css";
      el.textContent = UI_CSS;
      document.head.appendChild(el);
    }

    function InfoRow(props) {
      return h(
        "div",
        { className: "dah-item" },
        h("span", { className: "dah-label" }, props.label),
        h("span", { className: "dah-value" }, props.children),
      );
    }

    function checkLine(item, kind, index) {
      const parts = [];
      if (item.code) parts.push("[" + item.code + "]");
      if (item.id) parts.push(item.id);
      if (item.path) parts.push(item.path);
      const prefix = parts.length > 0 ? parts.join(" ") + "：" : "";
      return h(
        "div",
        { key: kind + "-" + index + "-" + parts.join("|"), className: "dah-check " + (kind === "error" ? "dah-err" : "dah-warn") },
        prefix + (item.message || ""),
      );
    }

    function docStatus(doc) {
      if (doc.exists && !doc.error) return h("span", { className: "dah-ok" }, "存在");
      if (doc.exists && doc.error) return h("span", { className: "dah-err" }, "存在但出错：" + doc.error);
      return h("span", { className: "dah-warn" }, "缺失" + (doc.error ? "（" + doc.error + "）" : ""));
    }

    function SettingsPage() {
      const [state, setState] = React.useState(null);
      const [stateErr, setStateErr] = React.useState(null);
      const [content, setContent] = React.useState("");
      const [savedContent, setSavedContent] = React.useState("");
      const [baseSha, setBaseSha] = React.useState("");
      const [loaded, setLoaded] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [msg, setMsg] = React.useState(null);
      const [conflict, setConflict] = React.useState(false);
      const [docQuery, setDocQuery] = React.useState("");
      const [docLayer, setDocLayer] = React.useState("");
      const [scanBusy, setScanBusy] = React.useState(false);
      const [starterBusy, setStarterBusy] = React.useState(false);
      const [starterMsg, setStarterMsg] = React.useState(null);
      const [instructionsBusy, setInstructionsBusy] = React.useState(false);
      const [instructionsMsg, setInstructionsMsg] = React.useState(null);

      const loadAll = React.useCallback(async (keepMsg) => {
        if (!keepMsg) setMsg(null);
        try {
          const both = await Promise.all([
            fetchJson("/api/agentdocs-tree/state"),
            fetchJson("/api/agentdocs-tree/content"),
          ]);
          const s = both[0];
          const c = both[1];
          const errs = [];
          if (s.ok && s.data) {
            setState(s.data);
            setStateErr(null);
            if (typeof s.data.error === "string" && s.data.error !== "") errs.push("状态：" + s.data.error);
          } else {
            const text = errorText(s.status, s.data);
            setStateErr(text);
            errs.push("状态：" + text);
          }
          if (c.ok && c.data) {
            const nextContent = typeof c.data.content === "string" ? c.data.content : "";
            setContent(nextContent);
            setSavedContent(nextContent);
            setBaseSha(typeof c.data.sha256 === "string" ? c.data.sha256 : "");
            setConflict(false);
            setLoaded(true);
            if (typeof c.data.error === "string" && c.data.error !== "") errs.push("内容：" + c.data.error);
          } else {
            const text = errorText(c.status, c.data);
            errs.push("内容：" + text);
          }
          if (errs.length > 0) setMsg({ kind: "warn", text: errs.join("；") });
          return Boolean(s.ok && c.ok);
        } catch (e) {
          const text = "网络错误：" + String((e && e.message) || e);
          setStateErr(text);
          setMsg({ kind: "err", text: text });
          return false;
        }
      }, []);

      React.useEffect(() => {
        loadAll();
      }, [loadAll]);

      const refreshState = React.useCallback(async () => {
        if (scanBusy) return;
        setScanBusy(true);
        try {
          const s = await fetchJson("/api/agentdocs-tree/state");
          if (s.ok && s.data) {
            setState(s.data);
            setStateErr(null);
          } else {
            setStateErr(errorText(s.status, s.data));
          }
        } catch (e) {
          setStateErr("网络错误：" + String((e && e.message) || e));
        } finally {
          setScanBusy(false);
        }
      }, [scanBusy]);

      const onSave = React.useCallback(async () => {
        if (busy) return;
        setBusy(true);
        setMsg(null);
        try {
          const r = await fetchJson("/api/agentdocs-tree/save", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: content, baseSha: baseSha }),
          });
          if (r.status === 409) {
            setConflict(true);
            setMsg({
              kind: "warn",
              text: "保存冲突（409）：指令文件已被其他改动更新。你的编辑内容已保留，请点击「重新加载」查看最新内容后再决定是否保存。",
            });
            return;
          }
          if (!r.ok || !r.data || r.data.ok !== true) {
            setMsg({ kind: "err", text: "保存失败：" + errorText(r.status, r.data) });
            return;
          }
          setConflict(false);
          const backupNote = r.data.backupPath ? "（旧内容已备份）" : "";
          setMsg({ kind: "ok", text: "已保存，下一轮生效" + backupNote });
          if (typeof r.data.sha256 === "string") setBaseSha(r.data.sha256);
          await loadAll(true);
        } catch (e) {
          setMsg({ kind: "err", text: "网络错误：" + String((e && e.message) || e) });
        } finally {
          setBusy(false);
        }
      }, [busy, content, baseSha, loadAll]);

      const onReload = React.useCallback(() => {
        if (busy) return;
        loadAll();
      }, [busy, loadAll]);

      const onInitDocs = React.useCallback(async () => {
        if (starterBusy || !state || !state.starter) return;
        setStarterBusy(true);
        setStarterMsg(null);
        try {
          const target = state.starter.target && state.starter.target.relative
            ? state.starter.target.relative
            : state.starter.configTarget;
          const r = await fetchJson("/api/agentdocs-tree/init-docs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ target }),
          });
          if (!r.ok || !r.data || r.data.ok !== true) {
            setStarterMsg({ kind: "err", text: "初始化失败：" + errorText(r.status, r.data) });
            return;
          }
          const created = Array.isArray(r.data.created) ? r.data.created.length : 0;
          const where = r.data.target && r.data.target.relative ? r.data.target.relative : "";
          setStarterMsg({ kind: "ok", text: "已初始化 " + created + " 个文件 → " + where + "（模板 " + (r.data.template ? r.data.template.name + " " + r.data.template.version : "") + "）" });
          await refreshState();
        } catch (e) {
          setStarterMsg({ kind: "err", text: "网络错误：" + String((e && e.message) || e) });
        } finally {
          setStarterBusy(false);
        }
      }, [starterBusy, state, refreshState]);

      const onInitInstructions = React.useCallback(async () => {
        if (instructionsBusy || !state || !state.instructions) return;
        setInstructionsBusy(true);
        setInstructionsMsg(null);
        try {
          const r = await fetchJson("/api/agentdocs-tree/init-instructions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          });
          if (!r.ok || !r.data || r.data.ok !== true) {
            setInstructionsMsg({ kind: "err", text: "初始化失败：" + errorText(r.status, r.data) });
            return;
          }
          const created = Array.isArray(r.data.created) ? r.data.created.length : 0;
          const skipped = Array.isArray(r.data.skipped) ? r.data.skipped.length : 0;
          const text = created > 0
            ? "已写入 " + created + " 个指令骨架文件" + (skipped > 0 ? "，跳过 " + skipped + " 个已有文件（不覆盖）" : "")
            : "没有缺失项，已跳过 " + skipped + " 个已有文件（不覆盖）";
          setInstructionsMsg({ kind: "ok", text });
          await loadAll(true);
        } catch (e) {
          setInstructionsMsg({ kind: "err", text: "网络错误：" + String((e && e.message) || e) });
        } finally {
          setInstructionsBusy(false);
        }
      }, [instructionsBusy, state, loadAll]);

      const editorBytes = bytesOf(content);
      const editorOver = editorBytes > MAX_BYTES;
      const dirty = content !== savedContent;
      const stateFile = state && state.file ? state.file : null;
      const stateSection = state && state.section ? state.section : null;
      const docs = state && Array.isArray(state.docs) ? state.docs : [];
      const documents = state && Array.isArray(state.documents) ? state.documents : [];
      const validation = state && state.validation && typeof state.validation === "object" ? state.validation : null;
      const errors = validation && Array.isArray(validation.errors) ? validation.errors : [];
      const warnings = validation && Array.isArray(validation.warnings) ? validation.warnings : [];
      const compList = state && Array.isArray(state.components) ? state.components : [];
      const disabledComps = compList.filter((c) => c && c.enabled === false).map((c) => c.id);
      const docMemory = state && state.docMemory && typeof state.docMemory === "object" ? state.docMemory : null;
      const dmLayers = docMemory && docMemory.byLayer && typeof docMemory.byLayer === "object" ? docMemory.byLayer : null;
      const dmLayerKeys = dmLayers ? Object.keys(dmLayers) : [];
      const dmIncomplete = docMemory && Array.isArray(docMemory.incomplete) ? docMemory.incomplete : [];
      const dmNonDoc = docMemory && docMemory.nonDocumentLinks && typeof docMemory.nonDocumentLinks === "object" ? docMemory.nonDocumentLinks : null;
      const dmEditable = docMemory && typeof docMemory.editableDocumentsTotal === "number" ? docMemory.editableDocumentsTotal : null;
      const dmExempt = docMemory && typeof docMemory.exemptDocuments === "number" ? docMemory.exemptDocuments : 0;
      const dmFieldLabels = { responsibility: "职责", notResponsible: "不负责", truth: "真源", verify: "改完验证" };
      const discovery = state && state.discovery && typeof state.discovery === "object" ? state.discovery : null;
      const hierarchy = state && state.hierarchy && typeof state.hierarchy === "object" ? state.hierarchy : null;
      const counts = discovery && discovery.countsByLayer && typeof discovery.countsByLayer === "object" ? discovery.countsByLayer : null;
      const toolInfo = state && state.tool && typeof state.tool === "object" ? state.tool : null;
      const changeWatch = state && state.changeWatch && typeof state.changeWatch === "object" ? state.changeWatch : null;
      const starter = state && state.starter && typeof state.starter === "object" ? state.starter : null;
      const starterTpl = starter && starter.template && typeof starter.template === "object" ? starter.template : null;
      const starterTarget = starter && starter.target && typeof starter.target === "object" ? starter.target : null;
      const starterTargetInitialized = Boolean(starter && starter.targetInitialized);
      const starterTargetUsable = Boolean(starterTarget && !starterTarget.error &&
        (!starterTarget.exists || (starterTarget.directory && !starterTarget.nonEmpty)));
      const canInitDocs = Boolean(starter && starterTpl && starterTarget && starterTargetUsable && !starterBusy);
      const instructions = state && state.instructions && typeof state.instructions === "object" ? state.instructions : null;
      const instructionsTpl = instructions && instructions.template && typeof instructions.template === "object" ? instructions.template : null;
      const instructionsTargets = instructions && Array.isArray(instructions.targets) ? instructions.targets : [];
      const instructionsMissing = instructions && typeof instructions.missing === "number" ? instructions.missing : instructionsTargets.filter((t) => !t.exists).length;
      const canInitInstructions = Boolean(instructions && instructionsTpl && instructionsMissing > 0 && !instructionsBusy);
      const cwStatus = changeWatch ? String(changeWatch.status || "error") : "disabled";
      const cwBadgeClass =
        cwStatus === "clean"
          ? "dah-badge dah-badge-ok"
          : cwStatus === "changed" || cwStatus === "error"
            ? "dah-badge dah-badge-err"
            : "dah-badge dah-badge-neutral";
      const cwBadgeText =
        cwStatus === "clean"
          ? "干净"
          : cwStatus === "changed"
            ? "有未对账变更"
            : cwStatus === "no-baseline"
              ? "尚无基线"
              : cwStatus === "error"
                ? "检测失败"
                : cwStatus === "disabled"
                  ? "未启用"
                  : cwStatus;
      const cwChanges = changeWatch && Array.isArray(changeWatch.changes) ? changeWatch.changes : [];
      const q = docQuery.trim().toLowerCase();
      const filteredDocs = documents.filter((d) => {
        if (docLayer !== "" && d.layer !== docLayer) return false;
        if (q === "") return true;
        const hay = [d.id, d.title, d.path].concat(Array.isArray(d.aliases) ? d.aliases : []).join("\n").toLowerCase();
        return hay.includes(q);
      });
      const layerList = LAYERS.slice();
      if (counts) {
        for (const key of Object.keys(counts)) {
          if (!layerList.includes(key)) layerList.push(key);
        }
      }
      for (const d of documents) {
        if (d && typeof d.layer === "string" && !layerList.includes(d.layer)) layerList.push(d.layer);
      }

      const msgClass =
        msg && msg.kind === "ok" ? "dah-msg dah-msg-ok" : msg && msg.kind === "warn" ? "dah-msg dah-msg-warn" : "dah-msg dah-msg-err";

      return h(
        "div",
        { className: "dah-root" },
        h("h3", { className: "dah-title" }, "系统指令"),
        h(
          "p",
          { className: "dah-desc" },
          "AgentDocsTree（兼容包名 dsh-agentdocs-tree）包含 AgentGuide / AgentDocsTree / DocMemory 三个组件：系统指令、模板初始化、文档树、文档记忆与变更感知。系统指令写入 user-system.md；只有点击「保存」才写盘，不自动保存，保存后下一轮生效。系统提示词第 " +
            (stateSection ? stateSection.order : 20) + " 段来自 user-system.md；只有点击「保存」才写盘，不自动保存，保存后下一轮生效。",
        ),
        disabledComps.length > 0 ? h("p", { className: "dah-desc" }, "已停用组件：" + disabledComps.join("、") + "（config.components 控制）") : null,
        msg ? h("div", { className: msgClass, role: "status" }, msg.text) : null,
        h(
          "div",
          { className: "dah-grid" },
          h(InfoRow, { label: "注入字节" },
            stateFile
              ? stateFile.bytes + " B / " + MAX_BYTES + " B（12 KB）" + (stateFile.overLimit ? "（超限，已截断注入）" : "")
              : "—"),
          h(InfoRow, { label: "注入 SHA" }, h("span", { className: "dah-mono" }, shortSha(stateFile && stateFile.sha256))),
          h(InfoRow, { label: "match" },
            state && state.match ? h("span", { className: "dah-ok" }, "一致") : h("span", { className: "dah-warn" }, "不一致")),
          h(InfoRow, { label: "order" }, stateSection ? stateSection.order + "（" + stateSection.name + "）" : "—"),
          h(InfoRow, { label: "最近组装" }, state ? formatIso(state.evaluatedAt) : "—"),
          h(InfoRow, { label: "错误" },
            state && (state.error || (stateFile && stateFile.overLimit))
              ? h("span", { className: "dah-warn" }, state.error ? state.error : "文件超过 12 KB，已截断注入")
              : "无"),
          h(InfoRow, { label: "编辑器字节" },
            h("span", { className: editorOver ? "dah-warn" : "dah-value" }, editorBytes + " B / " + MAX_BYTES + " B（12 KB）" + (editorOver ? "，超过上限，无法保存" : ""))),
          h(InfoRow, { label: "已载入 SHA" }, h("span", { className: "dah-mono" }, shortSha(baseSha))),
        ),
        h("textarea", {
          className: "dah-textarea",
          "aria-label": "系统指令内容",
          spellCheck: false,
          value: content,
          disabled: busy || !loaded,
          onChange: (e) => setContent(e.target.value),
          placeholder: loaded ? "" : "正在载入…",
        }),
        h(
          "div",
          { className: "dah-bar" },
          h("button", {
            type: "button",
            className: "dah-btn dah-btn-primary",
            disabled: busy || !loaded || editorOver,
            onClick: onSave,
          }, busy ? "保存中…" : "保存"),
          h("button", {
            type: "button",
            className: "dah-btn",
            disabled: busy,
            onClick: onReload,
          }, "重新加载"),
          dirty ? h("span", { className: "dah-desc" }, "有未保存的修改") : null,
          conflict ? h("span", { className: "dah-warn" }, "冲突：编辑内容已保留，请先重新加载确认最新内容") : null,
        ),
        h(
          "div",
          { className: "dah-section" },
          h("h3", { className: "dah-title" }, "AgentDocsTree 模板与初始化"),
          h(
            "p",
            { className: "dah-desc" },
            "AgentDocs 模板随插件内置（新树骨架：规则/能力/参考/经验/待办/配置变更账，支持嵌套目录），用于在数据根目录下生成文档骨架。只写入空目录或新目录；已有内容的目录会被拒绝，不覆盖真实文档。",
          ),
          !starter
            ? h("p", { className: "dah-desc" }, "模板状态不可用（插件可能尚未加载新版或状态读取失败）。")
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dah-bar" },
                  starter.initialized && starterTargetInitialized
                    ? h("span", { className: "dah-badge dah-badge-ok" }, "已初始化")
                    : starter.initialized
                      ? h("span", { className: "dah-badge dah-badge-neutral" }, "当前目标未初始化")
                      : h("span", { className: "dah-badge dah-badge-neutral" }, "未初始化"),
                  h("span", { className: "dah-desc" },
                    starterTpl
                      ? "模板：" + starterTpl.name + " " + starterTpl.version + "（" + starterTpl.fileCount + " 个文件）"
                      : "模板不可用" + (starter.templateError ? "：" + starter.templateError : "")),
                ),
                starterTpl && starterTpl.files
                  ? h("div", { className: "dah-desc" }, "模板文件：" + starterTpl.files.join("、"))
                  : null,
                h(
                  "div",
                  { className: "dah-grid" },
                  h(InfoRow, { label: "目标目录" },
                    starterTarget
                      ? h("span", { className: "dah-mono", title: starterTarget.path }, starterTarget.relative || starterTarget.path)
                      : "—"),
                  h(InfoRow, { label: "目录状态" },
                    !starterTarget
                      ? "—"
                      : starterTarget.error
                        ? h("span", { className: "dah-err" }, starterTarget.error)
                        : !starterTarget.exists
                          ? h("span", { className: "dah-ok" }, "尚未创建，可初始化")
                          : !starterTarget.directory
                            ? h("span", { className: "dah-err" }, "已存在但不是目录")
                            : starterTarget.nonEmpty
                              ? h("span", { className: "dah-warn" }, "已有 " + starterTarget.entryCount + " 项内容，不会覆盖")
                              : h("span", { className: "dah-ok" }, "空目录，可初始化")),
                  h(InfoRow, { label: "自动发现" }, starter.autoDiscover ? "已开启（初始化后自动加入文档根）" : "已关闭，需在 discovery.roots 中手动加入"),
                  h(InfoRow, { label: "上次初始化目标" },
                    starter.markerTarget && starter.markerTarget.relative
                      ? h("span", { className: "dah-mono" }, starter.markerTarget.relative)
                      : "—"),
                  h(InfoRow, { label: "初始化时间" }, starter.marker && starter.marker.initializedAt ? formatIso(starter.marker.initializedAt) : "—"),
                ),
                starter.markerError
                  ? h("div", { className: "dah-msg dah-msg-warn" }, "初始化标记异常：" + starter.markerError)
                  : null,
                !starterTargetUsable
                  ? starter.markerTargetDiffers
                    ? h("p", { className: "dah-desc" },
                        "上次初始化目标为 " + starter.markerTarget.relative + "；当前配置目标 " +
                          (starterTarget && (starterTarget.relative || starterTarget.path) || "—") +
                          " 已有内容或不可写入，不会覆盖。请改用一个空的 starter.target，或直接调用 init-docs 指定新目录。")
                    : starter.initialized
                      ? h("p", { className: "dah-desc" },
                          "已完成初始化。目标目录已有内容或不可写入，不会重复写入；如需另一份骨架，请先在插件配置 starter.target 指定新的空目录。")
                      : null
                  : starter.markerTargetDiffers
                    ? h("p", { className: "dah-desc" },
                        "配置已指定新的目标目录 " + (starterTarget.relative || starterTarget.path) +
                          "（上次初始化在 " + starter.markerTarget.relative + "）；点击初始化会写入新目录并自动备份旧标记。")
                    : starter.initialized
                      ? h("p", { className: "dah-desc" },
                          "标记目标为空或缺失，可重新初始化（旧标记会自动备份）。")
                      : null,
                starterTargetUsable
                  ? h(
                      "div",
                      { className: "dah-bar" },
                      h("button", {
                        type: "button",
                        className: "dah-btn dah-btn-primary",
                        disabled: !canInitDocs,
                        onClick: onInitDocs,
                      }, starterBusy ? "初始化中…" : "初始化 AgentDocs 模板"),
                      !starterTpl ? h("span", { className: "dah-warn" }, "内置模板不可用，无法初始化") : null,
                    )
                  : null,
                starterMsg
                  ? h("div", { className: starterMsg.kind === "ok" ? "dah-msg dah-msg-ok" : "dah-msg dah-msg-err", role: "status" }, starterMsg.text)
                  : null,
              ),
        ),
        h(
          "div",
          { className: "dah-section" },
          h("h3", { className: "dah-title" }, "指令骨架模板与初始化"),
          h(
            "p",
            { className: "dah-desc" },
            "内置 user-system.md（用户系统指令）与 AGENTS.md（全局兜底）两套通用骨架。只写入缺失文件；已有文件一律跳过、不覆盖，系统指令正文仍由上方编辑器管理。",
          ),
          !instructions
            ? h("p", { className: "dah-desc" }, "指令骨架状态不可用（插件可能尚未加载新版或状态读取失败）。")
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dah-bar" },
                  instructionsTpl
                    ? h("span", { className: "dah-badge dah-badge-neutral" }, "模板：" + instructionsTpl.name + " " + instructionsTpl.version + "（" + instructionsTpl.fileCount + " 个文件）")
                    : h("span", { className: "dah-warn" }, "模板不可用" + (instructions.templateError ? "：" + instructions.templateError : "")),
                  h("span", { className: "dah-desc" }, instructionsMissing === 0 ? "两个文件都已存在，不会覆盖" : "缺失 " + instructionsMissing + " 个文件，可初始化"),
                ),
                instructionsTpl && instructionsTpl.files
                  ? h("div", { className: "dah-desc" }, "模板文件：" + instructionsTpl.files.join("、"))
                  : null,
                h(
                  "div",
                  { className: "dah-grid" },
                  instructionsTargets.map((t, i) =>
                    h(InfoRow, { key: (t.role || t.name || "target") + "-" + i, label: t.name || t.role },
                      (t.relative || t.path) + "（" + (t.exists ? "已存在，跳过" : "缺失，可写入") + "）")),
                ),
                h(
                  "div",
                  { className: "dah-bar" },
                  h("button", {
                    type: "button",
                    className: "dah-btn dah-btn-primary",
                    disabled: !canInitInstructions,
                    onClick: onInitInstructions,
                  }, instructionsBusy ? "初始化中…" : "初始化指令骨架"),
                  !instructionsTpl ? h("span", { className: "dah-warn" }, "内置模板不可用，无法初始化") : null,
                  instructionsMissing === 0 ? h("span", { className: "dah-desc" }, "已有文件不会被覆盖；如需更新请手动编辑或使用上方编辑器") : null,
                ),
                instructionsMsg
                  ? h("div", { className: instructionsMsg.kind === "ok" ? "dah-msg dah-msg-ok" : "dah-msg dah-msg-err", role: "status" }, instructionsMsg.text)
                  : null,
              ),
        ),
        h(
          "div",
          { className: "dah-section" },
          h("h3", { className: "dah-title" }, "文档索引与层级（只读）"),
          h(
            "p",
            { className: "dah-desc" },
            "文档正文不进入系统提示，由 Agent 通过工具 " + (toolInfo && toolInfo.name ? toolInfo.name : "doc_route") +
  " 按 system → README/AGENTS → anything 的层级按需查询（list/route/tree/read/validate，登记用 register）；此区只读，不提供文档编辑。",
          ),
          stateErr ? h("div", { className: "dah-msg dah-msg-err" }, "文档状态读取失败：" + stateErr) : null,
          toolInfo
            ? h(
                "div",
                { className: "dah-desc" },
                "只读工具状态：",
                toolInfo.registered
                  ? h("span", { className: "dah-ok" }, toolInfo.name + " 已注册")
                  : h("span", { className: "dah-warn" }, toolInfo.name + " 未注册" + (toolInfo.error ? "（" + toolInfo.error + "）" : "")),
              )
            : null,
          validation
            ? h(
                "div",
                { className: "dah-bar" },
                validation.ok
                  ? h("span", { className: "dah-badge dah-badge-ok" }, "校验通过")
                  : h("span", { className: "dah-badge dah-badge-err" }, "校验失败"),
                h("span", { className: "dah-desc" }, "错误 " + errors.length + " 条 / 警告 " + warnings.length + " 条"),
                errors.length === 0 && warnings.length === 0 ? h("span", { className: "dah-ok" }, "无错误与警告") : null,
              )
            : h("div", { className: "dah-desc" }, stateErr ? "校验信息不可用（状态读取失败）" : "校验信息不可用"),
          validation && (errors.length > 0 || warnings.length > 0)
            ? h(
                "div",
                { className: "dah-checks" },
                errors.map((e, i) => checkLine(e, "error", i)),
                warnings.map((w, i) => checkLine(w, "warning", i)),
              )
            : null,
          discovery
            ? h(
                "div",
                { className: "dah-desc" },
                "扫描：" + formatIso(discovery.scannedAt) + " · 耗时 " + discovery.durationMs + " ms · 共 " +
                  discovery.total + " 篇 · 根目录 " + (Array.isArray(discovery.roots) ? discovery.roots.length : 0) + " 个",
              )
            : null,
          hierarchy
            ? h(
                "div",
                { className: "dah-desc" },
                "文档树：共 " + hierarchy.total + " 篇 · 父子链接 " + hierarchy.linkEdges + " 条 · 目录归属 " +
                  hierarchy.containmentEdges + " 条 · 最大深度 " + hierarchy.maxDepth + " · 断链 " + hierarchy.brokenRefs +
                  " · 父索引漏登记 " + hierarchy.parentIndexMissing + " · 孤儿 " + hierarchy.orphanDocs + " · 无父级 " + hierarchy.unlinked,
              )
            : null,
          counts
            ? h(
                "div",
                { className: "dah-chips" },
                layerList.filter((key) => Object.prototype.hasOwnProperty.call(counts, key) || key === "system").map((key) =>
                  h("span", { key: "chip-" + key, className: "dah-chip" }, (LAYER_LABELS[key] || key) + " " + (counts[key] || 0)),
                ),
              )
            : null,
          h(
            "div",
            { className: "dah-bar" },
            h("input", {
              className: "dah-input",
              type: "search",
              placeholder: "过滤：id / 标题 / 路径 / 别名",
              value: docQuery,
              onChange: (e) => setDocQuery(e.target.value),
            }),
            h(
              "select",
              { className: "dah-select", value: docLayer, onChange: (e) => setDocLayer(e.target.value) },
              h("option", { value: "" }, "全部层"),
              layerList.map((key) => h("option", { key: "opt-" + key, value: key }, (LAYER_LABELS[key] || key) + "（" + key + "）")),
            ),
            h("button", {
              type: "button",
              className: "dah-btn",
              disabled: scanBusy,
              onClick: refreshState,
            }, scanBusy ? "扫描中…" : "刷新扫描"),
            h("span", { className: "dah-desc" }, "显示 " + filteredDocs.length + " / " + documents.length + " 篇"),
          ),
          h("p", { className: "dah-desc" }, "「刷新扫描」只重新读取状态，不写盘，也不会改动或保存编辑器里的内容。"),
          documents.length === 0
            ? h("p", { className: "dah-desc" }, stateErr ? "暂时无法获取文档列表。" : "尚未发现任何文档。")
            : h(
                "div",
                { className: "dah-scroll" },
                h(
                  "table",
                  { className: "dah-docs" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, "id"),
                      h("th", null, "标题"),
                      h("th", null, "layer"),
                      h("th", null, "owner"),
                      h("th", null, "required"),
                      h("th", null, "字节"),
                      h("th", null, "SHA 前 12 位"),
                      h("th", null, "更新时间"),
                      h("th", null, "存在 / 错误状态"),
                    ),
                  ),
                  h(
                    "tbody",
                    null,
                    filteredDocs.map((d) =>
                      h(
                        "tr",
                        { key: d.id },
                        h("td", { className: "dah-mono", title: d.path + (d.aliases && d.aliases.length > 0 ? "\n别名：" + d.aliases.join("、") : "") }, d.id),
                        h("td", null, d.title || "—"),
                        h("td", null, (LAYER_LABELS[d.layer] || d.layer || "—") + "（" + (d.layer || "—") + "）"),
                        h("td", { className: "dah-mono" }, d.owner || "—"),
                        h("td", null, d.required ? "是" : "—"),
                        h("td", null, d.exists ? String(d.bytes) + " B" : "—"),
                        h("td", { className: "dah-mono" }, shortSha(d.sha256)),
                        h("td", null, d.exists ? formatMs(d.mtimeMs) : "—"),
                        h("td", null, docStatus(d)),
                      ),
                    ),
                  ),
                ),
              ),
          docs.length > 0
            ? h(
                "details",
                null,
                h("summary", { className: "dah-desc" }, "旧版只读文档状态（docs[]，兼容字段）"),
                h(
                  "div",
                  { className: "dah-chips", style: { marginTop: "6px" } },
                  docs.map((d) =>
                    h("span", { key: "legacy-" + d.id, className: "dah-chip" },
                      d.id + "：" + (d.exists ? d.bytes + " B · " + shortSha(d.sha256) : "缺失" + (d.error ? "（" + d.error + "）" : ""))),
                  ),
                ),
              )
            : null,
        ),
        h(
          "div",
          { className: "dah-section" },
          h("h3", { className: "dah-title" }, "文档记忆健康（只读）"),
          h("p", { className: "dah-desc" }, "DocMemory 解析文档四行头（职责/不负责/真源/改完验证）与索引，生成可检索的文档型记忆卡片；此区只读统计，不修改文件。覆盖率只统计文档（.md/.markdown/.mdx/.txt/.rst）；system/instruction 提示文档按约定豁免；README 链接带入的 .cmd/.mjs/.json 等非文档链接产物单列，不计入覆盖率与缺头清单。"),
          !docMemory
            ? h("p", { className: "dah-desc" }, disabledComps.includes("DocMemory") ? "DocMemory 组件已停用（config.components.DocMemory=false）。" : "文档记忆状态不可用（插件可能尚未加载新版或状态读取失败）。")
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dah-bar" },
                  (docMemory.missingMetadata + docMemory.partialMetadata) === 0
                    ? h("span", { className: "dah-badge dah-badge-ok" }, "四行头完整")
                    : h("span", { className: "dah-badge dah-badge-err" }, "有缺头/不完整"),
                  h("span", { className: "dah-desc" },
                    "文档 " + docMemory.total + " 篇（可编辑 " + (dmEditable !== null ? dmEditable : "—") + "）· 完整 " + docMemory.fullMetadata + " · 不完整 " + docMemory.partialMetadata +
                    " · 缺头 " + docMemory.missingMetadata + " · 豁免 " + dmExempt + " · 覆盖率 " + (docMemory.coveragePct !== undefined ? docMemory.coveragePct : "—") +
                    "% · 索引链接 " + docMemory.linkCount + " 条 · 读取错误 " + docMemory.readErrors +
                    (dmNonDoc && dmNonDoc.total ? " · 非文档链接产物 " + dmNonDoc.total + " 条（单列，不计入覆盖率）" : "")),
                ),
                dmLayers && dmLayerKeys.length > 0
                  ? h(
                      "div",
                      { className: "dah-scroll" },
                      h(
                        "table",
                        { className: "dah-docs" },
                        h("thead", null, h("tr", null,
                          h("th", null, "层"), h("th", null, "文档"), h("th", null, "完整"), h("th", null, "不完整"),
                          h("th", null, "缺头"), h("th", null, "豁免"), h("th", null, "覆盖率"))),
                        h("tbody", null, dmLayerKeys.map((key) => {
                          const row = dmLayers[key] || {};
                          const editableRow = (row.full || 0) + (row.partial || 0) + (row.missing || 0);
                          const pct = editableRow ? Math.round(((row.full || 0) / editableRow) * 1000) / 10 : null;
                          return h("tr", { key: "dm-layer-" + key },
                            h("td", null, (LAYER_LABELS[key] || key) + "（" + key + "）"),
                            h("td", null, String(row.total || 0)),
                            h("td", null, String(row.full || 0)),
                            h("td", null, String(row.partial || 0)),
                            h("td", null, String(row.missing || 0)),
                            h("td", null, String(row.exempt || 0)),
                            h("td", null, pct === null ? "—" : pct + "%"));
                        })),
                      ),
                    )
                  : null,
                dmIncomplete.length > 0
                  ? h(
                      "details",
                      null,
                      h("summary", { className: "dah-desc" }, "缺头/不完整文档（" + dmIncomplete.length + " 篇；仅可编辑文档，展开只读查看）"),
                      h(
                        "div",
                        { className: "dah-scroll", style: { marginTop: "6px" } },
                        h(
                          "table",
                          { className: "dah-docs" },
                          h("thead", null, h("tr", null,
                            h("th", null, "id"), h("th", null, "标题"), h("th", null, "层"), h("th", null, "缺失字段"), h("th", null, "路径"))),
                          h("tbody", null,
                            dmIncomplete.map((d) =>
                              h("tr", { key: "dm-miss-" + d.id },
                                h("td", { className: "dah-mono" }, d.id),
                                h("td", null, d.title || "—"),
                                h("td", null, LAYER_LABELS[d.layer] || d.layer || "—"),
                                h("td", null, (Array.isArray(d.missing) ? d.missing.map((x) => dmFieldLabels[x] || x).join("、") : "—")),
                                h("td", { className: "dah-mono", title: d.path }, String(d.path || ""))
                              )
                            )
                          )
                        ),
                      )
                    )
                  : h("p", { className: "dah-desc" }, "所有可编辑文档都带有完整四行头（豁免提示文件与非文档链接产物不计入）。"),
              ),
        ),
        h(
          "div",
          { className: "dah-section" },
          h("h3", { className: "dah-title" }, "变更感知（只读）"),
          h(
            "p",
            { className: "dah-desc" },
            "系统提示词组装时用 mtime+size 快路径检查关键文件指纹；无未对账漂移时变更感知段为空，不占 token。此区只读，不写流水、不触发对账。",
          ),
          !changeWatch
            ? h("p", { className: "dah-desc" }, "变更感知状态不可用（插件可能尚未加载新版或状态读取失败）。")
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dah-bar" },
                  h("span", { className: cwBadgeClass }, cwBadgeText),
                  h("span", { className: "dah-desc" }, changeWatch.summary || "—"),
                ),
                h(
                  "div",
                  { className: "dah-grid" },
                  h(InfoRow, { label: "基线" },
                    changeWatch.baselineAt
                      ? formatIso(changeWatch.baselineAt) + (changeWatch.baselineDigest ? " · " + shortSha(changeWatch.baselineDigest) : "")
                      : "—"),
                  h(InfoRow, { label: "未对账变更" }, changeWatch.changed ? changeWatch.totalChanges + " 项" : "无"),
                  h(InfoRow, { label: "最近检测" }, formatIso(changeWatch.lastDetectedAt)),
                  h(InfoRow, { label: "最近对账" }, formatIso(changeWatch.lastReconciledAt)),
                ),
                changeWatch.error
                  ? h("div", { className: "dah-msg dah-msg-err" }, "变更检测错误：" + changeWatch.error)
                  : null,
                cwChanges.length > 0
                  ? h(
                      "div",
                      { className: "dah-checks" },
                      cwChanges.map((line, i) => h("div", { key: "cw-" + i, className: "dah-check dah-warn" }, line)),
                      changeWatch.totalChanges > cwChanges.length
                        ? h("div", { className: "dah-check dah-desc" }, "另有 " + (changeWatch.totalChanges - cwChanges.length) + " 项，运行变更查询查看完整明细。")
                        : null,
                    )
                  : null,
                (changeWatch.commands && (changeWatch.commands.summary || changeWatch.commands.reconcile))
                  ? h(
                      "p",
                      { className: "dah-desc" },
                      "只读提示：" +
                        (changeWatch.commands.summary ? "查看变更用 " + changeWatch.commands.summary : "") +
                        (changeWatch.commands.summary && changeWatch.commands.reconcile ? "；" : "") +
                        (changeWatch.commands.reconcile ? "确认后对账用 " + changeWatch.commands.reconcile + " 更新基线。" : ""),
                    )
                  : null,
                h(
                  "div",
                  { className: "dah-bar" },
                  h("button", {
                    type: "button",
                    className: "dah-btn",
                    disabled: scanBusy,
                    onClick: refreshState,
                  }, scanBusy ? "刷新中…" : "刷新变更状态"),
                ),
              ),
        ),
      );
    }

    function apply(ctx) {
      injectUiCss();
      ctx.slots.inject("settings.section", () =>
        ctx.slots.register(
          { name: "settings.section", id: "agentdocs-tree", order: 25, label: "AgentDocsTree" },
          SettingsPage,
        ),
      );
    }

    return { apply, inject: ["slots"] };
  },
});
