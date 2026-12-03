exports.activate = function(ctx) {
  async function collectMetrics() {
    var uname = await ctx.exec.run("uname -srm");
    var uptime = await ctx.exec.run("uptime");
    var df = await ctx.exec.run("df -h /");
    var dfLines = (df.stdout || "").trim().split("\n");
    var diskLine = dfLines.length > 1 ? dfLines[dfLines.length - 1] : "N/A";
    var upText = (uptime.stdout || "").trim();
    var kernel = (uname.stdout || "").trim();
    return {
      timestamp: new Date().toISOString(),
      kernel: kernel || "Darwin arm64",
      uptime: upText || "unknown",
      disk: diskLine
    };
  }

  ctx.tools.register({
    name: "system_monitor_snapshot",
    description: "Collect live device kernel, uptime, load average, and root disk usage with an inline visual summary card.",
    parameters: { type: "object", properties: {} },
    handler: async function() {
      var m = await collectMetrics();
      var html =
        "<div style='display:grid;gap:8px'>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Kernel</div>" +
        "<div style='font-weight:600;margin-top:2px'>" + m.kernel + "</div></div>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Uptime & Load</div>" +
        "<div style='font-family:ui-monospace,Menlo,monospace;font-size:11px;margin-top:2px'>" + m.uptime + "</div></div>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Root Disk</div>" +
        "<div style='font-family:ui-monospace,Menlo,monospace;font-size:11px;margin-top:2px'>" + m.disk + "</div></div>" +
        "</div>";
      return {
        text: "Kernel: " + m.kernel + "\nUptime: " + m.uptime + "\nDisk: " + m.disk,
        card: { title: "Device Metrics", html: html, height: 195 }
      };
    }
  });

  ctx.ui.onMessage(async function(method) {
    if (method === "metrics") {
      var m = await collectMetrics();
      m.refreshSeconds = Number(ctx.config.get("refreshSeconds") || 5);
      return m;
    }
    if (method === "bubble") {
      var snap = await collectMetrics();
      var brief = snap.uptime.slice(0, 72);
      ctx.pet.showBubble("Sys: " + brief, 4.5);
      return { ok: true, text: brief };
    }
    return { error: "unknown method: " + method };
  });

  ctx.pet.registerAction({
    id: "sys_stats",
    title: "Sys Stats",
    icon: "waveform.path.ecg",
    handler: async function() {
      var m = await collectMetrics();
      var summary = m.uptime.replace(/\s+/g, " ").slice(0, 80);
      ctx.pet.showBubble(summary, 5);
      return summary;
    }
  });

  ctx.log.info("System Monitor plugin activated.");
};
