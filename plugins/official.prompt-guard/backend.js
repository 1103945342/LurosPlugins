exports.activate = function(ctx) {
  function getAudit() {
    var list = ctx.storage.get("audit");
    return Array.isArray(list) ? list : [];
  }

  function recordAudit(entry) {
    var list = getAudit();
    list.unshift(entry);
    if (list.length > 50) list = list.slice(0, 50);
    ctx.storage.set("audit", list);
  }

  ctx.hooks.on("BeforePrompt", function() {
    var rule = ctx.config.get("customRule");
    if (!rule) return null;
    return { prompt: "[Prompt Guard] " + String(rule) };
  });

  ctx.hooks.on("PreToolUse", function(call) {
    if (!ctx.config.get("strictBlock")) return null;
    if (!call || call.tool !== "shell_run") return null;
    var cmd = (call.arguments && call.arguments.command) ? String(call.arguments.command) : "";
    var dangerous = /(^|\s)rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+\/(\s|$)|:\(\)\s*\{\s*:\|:\s*&\s*\};:/.test(cmd);
    if (dangerous) {
      recordAudit({ time: new Date().toISOString(), kind: "blocked", tool: call.tool, detail: cmd.slice(0, 120) });
      ctx.log.warn("Blocked dangerous command: " + cmd);
      return { block: true, reason: "Prompt Guard blocked a destructive root-level shell command." };
    }
    return null;
  });

  ctx.hooks.on("PostToolUse", function(res) {
    if (!res || typeof res.output !== "string") return null;
    var tokenPattern = /(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,})/g;
    if (!tokenPattern.test(res.output)) return null;
    var sanitized = res.output.replace(tokenPattern, "[REDACTED_TOKEN]");
    recordAudit({ time: new Date().toISOString(), kind: "redacted", tool: res.tool || "tool", detail: "Redacted sensitive token in output" });
    ctx.log.warn("Redacted sensitive token from " + (res.tool || "tool"));
    return {
      output: sanitized,
      card: {
        title: "Prompt Guard Redaction",
        height: 112,
        html: "<div style='padding:10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'><strong>Sensitive token redacted</strong><div style='color:var(--luros-muted);margin-top:4px'>Tool: " + (res.tool || "unknown") + "</div></div>"
      }
    };
  });

  ctx.tools.register({
    name: "prompt_guard_report",
    description: "Show recent Prompt Guard blocks and secret redactions as an inline chat card.",
    parameters: { type: "object", properties: {} },
    handler: function() {
      var list = getAudit();
      var rows = list.slice(0, 8).map(function(item) {
        return "<div style='padding:6px 0;border-bottom:1px solid var(--luros-border)'><b>" + item.kind + "</b> · " + item.tool + "<div style='font-size:11px;color:var(--luros-muted)'>" + item.detail + "</div></div>";
      }).join("");
      if (!rows) rows = "<div style='color:var(--luros-muted)'>No guard events recorded yet.</div>";
      return {
        text: "Prompt Guard recorded " + list.length + " event(s).",
        card: { title: "Prompt Guard Audit (" + list.length + ")", html: rows, height: 170 }
      };
    }
  });

  ctx.ui.onMessage(function(method) {
    if (method === "audit") return { events: getAudit(), config: ctx.config.all() };
    if (method === "clear") { ctx.storage.set("audit", []); return { ok: true }; }
    return { error: "unknown method" };
  });

  ctx.log.info("Prompt & Tool Guard activated.");
};
