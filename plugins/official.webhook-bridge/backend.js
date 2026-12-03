exports.activate = function(ctx) {
  var port = Number(ctx.config.get("port") || 18765);
  var listening = false;

  function getEvents() {
    var list = ctx.storage.get("events");
    return Array.isArray(list) ? list : [];
  }

  function pushEvent(ev) {
    var list = getEvents();
    list.unshift(ev);
    if (list.length > 40) list = list.slice(0, 40);
    ctx.storage.set("events", list);
  }

  listening = ctx.service.startHttpServer(port, function(req) {
    if (req.path === "/health") {
      return { status: 200, body: JSON.stringify({ ok: true, plugin: ctx.pluginID, port: port }) };
    }
    var expected = String(ctx.config.get("secretToken") || "").trim();
    if (expected) {
      var provided = (req.headers && (req.headers["x-webhook-token"] || "")) || "";
      if (provided !== expected) {
        return { status: 401, body: JSON.stringify({ error: "unauthorized" }) };
      }
    }
    var parsed = {};
    try { parsed = req.body ? JSON.parse(req.body) : {}; } catch (e) { parsed = { text: req.body }; }
    var title = String(parsed.title || "Webhook");
    var message = String(parsed.message || parsed.text || req.path);
    pushEvent({
      time: new Date().toISOString(),
      method: req.method,
      path: req.path,
      title: title,
      message: message
    });
    ctx.service.notify({ title: title, body: message });
    if (ctx.config.get("autoTriggerAgent") && parsed.prompt) {
      ctx.service.triggerAgent({ projectId: parsed.projectId || null, prompt: String(parsed.prompt) });
    }
    ctx.log.info("Received " + req.method + " " + req.path + ": " + message);
    return { status: 200, body: JSON.stringify({ ok: true, received: title }) };
  });

  ctx.hooks.on("AfterTurn", function(turn) {
    ctx.log.info("Observed Agent turn completion (" + (turn && turn.reason ? turn.reason : "done") + ")");
  });

  ctx.tools.register({
    name: "webhook_recent_events",
    description: "List recent incoming local HTTP webhook events received by the Webhook Bridge plugin.",
    parameters: { type: "object", properties: {} },
    handler: function() {
      var events = getEvents();
      var summary = events.slice(0, 10).map(function(e) {
        return "- [" + e.time + "] " + e.title + ": " + e.message;
      }).join("\n");
      return summary || "No webhook events received yet. Listening on 127.0.0.1:" + port + " (" + listening + ").";
    }
  });

  ctx.pet.registerAction({
    id: "webhook_status",
    title: "Webhook",
    icon: "dot.radiowaves.left.and.right",
    handler: function() {
      var count = getEvents().length;
      var msg = (listening ? "Webhook :" + port : "Webhook offline") + " (" + count + " events)";
      ctx.pet.showBubble(msg, 4);
      return msg;
    }
  });

  ctx.ui.onMessage(function(method) {
    if (method === "state") {
      return { port: port, listening: listening, events: getEvents() };
    }
    if (method === "test") {
      var ev = { time: new Date().toISOString(), method: "LOCAL", path: "/test", title: "Test Ping", message: "Webhook Bridge is active on :" + port };
      pushEvent(ev);
      ctx.pet.showBubble(ev.message, 4);
      return { ok: true, event: ev };
    }
    if (method === "clear") {
      ctx.storage.set("events", []);
      return { ok: true };
    }
    return { error: "unknown method" };
  });

  ctx.log.info("Webhook Bridge listening=" + listening + " on port " + port);
};
