exports.activate = function(ctx) {
  var showRing = ctx.config.get("showComposerRing");
  if (showRing === undefined || showRing === null) {
    showRing = true;
  }
  var showOverlay = ctx.storage.get("showOverlay") === true;

  function parseDiskPercent(diskLine) {
    var m = String(diskLine || "").match(/(\d{1,3})%/);
    if (!m) return 0;
    var pct = parseInt(m[1], 10);
    if (isNaN(pct)) return 0;
    return Math.max(0, Math.min(100, pct));
  }

  function parseLoadSummary(upText) {
    var s = String(upText || "");
    var m = s.match(/load averages?:\s*([^\n]+)/i);
    if (m && m[1]) return "Load " + m[1].trim();
    var nums = s.match(/(\d+\.\d+[,，\s]+\d+\.\d+[,，\s]+\d+\.\d+)/);
    if (nums && nums[1]) return "Load " + nums[1].trim();
    return s.replace(/\s+/g, " ").trim().slice(0, 32);
  }

  function ringColorForPercent(pct) {
    if (pct >= 85) return "red";
    if (pct >= 65) return "orange";
    return "teal";
  }

  async function collectMetrics() {
    var uname = await ctx.exec.run("uname -srm");
    var uptime = await ctx.exec.run("uptime");
    var df = await ctx.exec.run("df -h /");
    var dfLines = (df.stdout || "").trim().split("\n");
    var diskLine = dfLines.length > 1 ? dfLines[dfLines.length - 1] : "N/A";
    var upText = (uptime.stdout || "").trim();
    var kernel = (uname.stdout || "").trim();
    var diskPercent = parseDiskPercent(diskLine);
    return {
      timestamp: new Date().toISOString(),
      kernel: kernel || "Darwin arm64",
      uptime: upText || "unknown",
      disk: diskLine,
      diskPercent: diskPercent,
      loadSummary: parseLoadSummary(upText)
    };
  }

  function formatSnapshotAlert(m) {
    return {
      title: "System Snapshot",
      message: "Kernel: " + m.kernel + "\nDisk: " + m.diskPercent + "% (" + m.disk + ")\n" + m.loadSummary
    };
  }

  function syncGlobalSlots(m) {
    var pct = m ? m.diskPercent : 0;
    var loadText = m ? (pct + "% · " + m.loadSummary) : "Sampling…";

    if (showRing) {
      ctx.ui.composer.setItem({
        id: "disk_ring",
        kind: "ring",
        title: "Disk Usage (" + pct + "%)",
        progress: pct / 100.0,
        text: String(pct),
        color: ringColorForPercent(pct),
        order: 10,
        onTap: async function() {
          var latest = await collectMetrics();
          syncGlobalSlots(latest);
          return { openPanel: true };
        }
      });
    } else {
      ctx.ui.composer.removeItem("disk_ring");
    }

    ctx.ui.settings.addRow({
      id: "sys_live_status",
      section: "environment",
      title: "System Monitor",
      subtitle: loadText,
      symbol: "waveform.path.ecg",
      order: 10,
      onTap: async function() {
        var latest = await collectMetrics();
        syncGlobalSlots(latest);
        return formatSnapshotAlert(latest);
      }
    });

    ctx.ui.settings.addRow({
      id: "sys_ring_toggle",
      section: "environment",
      title: "Composer Disk Ring",
      symbol: "gauge",
      toggleValue: !!showRing,
      order: 11,
      onToggle: async function(payload) {
        showRing = !!(payload && payload.value);
        var latest = await collectMetrics();
        syncGlobalSlots(latest);
        return showRing ? "Composer disk ring enabled" : "Composer disk ring hidden";
      }
    });

    ctx.ui.settings.addRow({
      id: "sys_overlay_toggle",
      section: "environment",
      title: "Floating Disk Overlay",
      symbol: "sparkles",
      toggleValue: !!showOverlay,
      order: 12,
      onToggle: async function(payload) {
        showOverlay = !!(payload && payload.value);
        ctx.storage.set("showOverlay", showOverlay);
        var latest = await collectMetrics();
        syncGlobalSlots(latest);
        return showOverlay ? "Floating disk overlay enabled" : "Floating disk overlay hidden";
      }
    });

    if (showOverlay) {
      ctx.ui.overlays.set({
        id: "floating_disk_ring",
        screen: "*",
        kind: "ring",
        title: "Disk Usage (" + pct + "%)",
        progress: pct / 100.0,
        text: String(pct),
        color: ringColorForPercent(pct),
        anchor: "bottomRight",
        offsetX: 16,
        offsetY: 130,
        draggable: true,
        order: 10,
        onTap: async function() {
          var latest = await collectMetrics();
          syncGlobalSlots(latest);
          return formatSnapshotAlert(latest);
        }
      });
    } else {
      ctx.ui.overlays.remove("floating_disk_ring");
    }

    // Universal view-tree patch example: inject a native row into a secondary screen (`AboutViewController`)
    ctx.ui.patch.addTableRow({
      id: "about_device_health",
      screen: "AboutViewController",
      title: "Device Health",
      detail: loadText,
      symbol: "waveform.path.ecg",
      color: ringColorForPercent(pct),
      order: 10,
      onTap: async function() {
        var latest = await collectMetrics();
        syncGlobalSlots(latest);
        return formatSnapshotAlert(latest);
      }
    });

    ctx.ui.sidebar.setItem({
      id: "sys_snapshot",
      title: "System Snapshot",
      subtitle: pct + "% Disk",
      symbol: "waveform.path.ecg",
      order: 10,
      onTap: async function() {
        var latest = await collectMetrics();
        syncGlobalSlots(latest);
        return formatSnapshotAlert(latest);
      }
    });
  }

  // Register global menus in chat `…` and settings `…`
  ctx.ui.menus.add({
    id: "chat_sys_snapshot",
    slot: "chat.more",
    title: "System Snapshot",
    symbol: "waveform.path.ecg",
    order: 10,
    onTap: async function() {
      var m = await collectMetrics();
      syncGlobalSlots(m);
      return formatSnapshotAlert(m);
    }
  });

  ctx.ui.menus.add({
    id: "settings_sys_snapshot",
    slot: "settings.more",
    title: "System Snapshot",
    symbol: "waveform.path.ecg",
    order: 10,
    onTap: async function() {
      var m = await collectMetrics();
      syncGlobalSlots(m);
      return formatSnapshotAlert(m);
    }
  });

  // Register global `/sys` slash command in chat composer
  ctx.ui.commands.register({
    name: "sys",
    description: "Show live device kernel, load average, and root disk usage.",
    handler: async function() {
      var m = await collectMetrics();
      syncGlobalSlots(m);
      return formatSnapshotAlert(m);
    }
  });

  // Initial synchronous placeholder + immediate live sample + periodic refresh
  syncGlobalSlots(null);
  collectMetrics().then(syncGlobalSlots).catch(function(err) {
    ctx.log.warn("Initial metrics sample failed: " + String(err));
  });

  var intervalSec = Math.max(5, Number(ctx.config.get("refreshSeconds") || 15));
  ctx.service.setInterval(function() {
    collectMetrics().then(syncGlobalSlots).catch(function() {});
  }, intervalSec * 1000);

  ctx.config.onChange(function(cfg) {
    if (cfg && cfg.showComposerRing !== undefined) {
      showRing = !!cfg.showComposerRing;
      collectMetrics().then(syncGlobalSlots).catch(function() {});
    }
  });

  ctx.tools.register({
    name: "system_monitor_snapshot",
    description: "Collect live device kernel, uptime, load average, and root disk usage with an inline visual summary card.",
    parameters: { type: "object", properties: {} },
    handler: async function() {
      var m = await collectMetrics();
      syncGlobalSlots(m);
      var html =
        "<div style='display:grid;gap:8px'>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Kernel</div>" +
        "<div style='font-weight:600;margin-top:2px'>" + m.kernel + "</div></div>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Uptime & Load</div>" +
        "<div style='font-family:ui-monospace,Menlo,monospace;font-size:11px;margin-top:2px'>" + m.uptime + "</div></div>" +
        "<div style='padding:8px 10px;border-radius:10px;background:var(--luros-card);border:1px solid var(--luros-border)'>" +
        "<div style='font-size:11px;color:var(--luros-muted)'>Root Disk (" + m.diskPercent + "%)</div>" +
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
      syncGlobalSlots(m);
      m.refreshSeconds = Number(ctx.config.get("refreshSeconds") || 15);
      return m;
    }
    if (method === "bubble") {
      var snap = await collectMetrics();
      var brief = snap.diskPercent + "% disk · " + snap.loadSummary;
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
      syncGlobalSlots(m);
      var summary = m.diskPercent + "% disk · " + m.loadSummary;
      ctx.pet.showBubble(summary, 5);
      return summary;
    }
  });

  ctx.log.info("System Monitor v1.2.0 activated with universal global UI engine slots.");
};
