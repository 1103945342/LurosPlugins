exports.activate = function(ctx) {
  function scaffoldPlugin(id, displayName) {
    var cleanID = String(id || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,94}[a-z0-9]$/.test(cleanID)) {
      throw new Error("Invalid plugin ID. Use lowercase letters, digits, dots, hyphens, or underscores.");
    }
    var base = ctx.dataRoot + "/Plugins/" + cleanID;
    if (ctx.fs.exists(base + "/manifest.json")) {
      throw new Error("Plugin already exists: " + cleanID);
    }
    ctx.fs.mkdir(base + "/ui");
    var title = String(displayName || cleanID).trim() || cleanID;
    var manifest = {
      schemaVersion: 1,
      id: cleanID,
      name: title,
      localizedNames: { en: title, "zh-Hans": title },
      version: "0.1.0",
      author: "Local",
      description: "Created with Plugin Creator Studio.",
      localizedDescriptions: { en: "Created with Plugin Creator Studio.", "zh-Hans": "通过插件创作助手创建。" },
      icon: "sparkles",
      main: "backend.js",
      ui: { entry: "ui/index.html", placement: ["plugins"] },
      settings: [],
      contributes: { tools: true, hooks: [], petActions: true, backgroundService: false }
    };
    ctx.fs.writeFile(base + "/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
    ctx.fs.writeFile(base + "/backend.js",
      "exports.activate = function(ctx) {\n" +
      "  ctx.tools.register({\n" +
      "    name: '" + cleanID.replace(/[^a-z0-9]/g, "_") + "_hello',\n" +
      "    description: 'Sample tool created by Plugin Studio.',\n" +
      "    parameters: { type: 'object', properties: { name: { type: 'string' } } },\n" +
      "    handler: function(args) {\n" +
      "      return 'Hello from " + title + ", ' + (args.name || 'Luros') + '!';\n" +
      "    }\n" +
      "  });\n" +
      "  ctx.ui.onMessage(function(method) {\n" +
      "    if (method === 'ping') return { ok: true, time: new Date().toISOString() };\n" +
      "    return { error: 'unknown method' };\n" +
      "  });\n" +
      "  ctx.log.info('Activated " + cleanID + "');\n" +
      "};\n"
    );
    ctx.fs.writeFile(base + "/ui/index.html",
      "<!doctype html><html><body style='font-family:-apple-system;padding:16px;background:var(--luros-bg);color:var(--luros-fg)'>" +
      "<h2>" + title + "</h2><p id='out'>Ready.</p>" +
      "<button onclick=\"window.luros.invoke('ping').then(r=>document.getElementById('out').textContent=JSON.stringify(r))\">Ping Backend</button>" +
      "</body></html>\n"
    );
    ctx.log.info("Scaffolded plugin at " + base);
    return { id: cleanID, path: base };
  }

  ctx.ui.onMessage(function(method, payload) {
    if (method === "scaffold") {
      return scaffoldPlugin(payload && payload.id, payload && payload.name);
    }
    return { error: "unknown method: " + method };
  });

  ctx.pet.registerAction({
    id: "studio_ping",
    title: "Studio",
    icon: "hammer.circle",
    handler: function() {
      var msg = "Plugin Studio ready in ~/Documents/com.fluoxetine.luros/Plugins";
      ctx.pet.showBubble(msg, 4);
      return msg;
    }
  });

  ctx.log.info("Plugin Creator Studio activated.");
};
