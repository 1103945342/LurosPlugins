// 项目 Token 用量：读取 Luros 会话事件里的 usage，默认只看当前项目，价格取自 ModelData/models.json。
// v1.2.0：按 mtime/size 签名做增量扫描，只重新解析变化的会话；扫描在后台分片执行，
// UI 通过 progress 轮询拿到进度，面板打开时立即用缓存出图，不再卡住。

var SESSIONS = null;
var CACHE_KEY = "scan";
var CACHE_VERSION = 3;

var fsExists = function () { return false; };
var fsReadDir = function () { return null; };
var fsReadFile = function () { return null; };

var progress = {
  active: false, phase: "idle", done: 0, total: 0, cached: 0,
  current: "", startedAt: 0, finishedAt: 0, error: null, sigMode: false
};

function resolveSessions() {
  var direct = "/var/mobile/Documents/com.fluoxetine.luros/sessions";
  try { if (fsExists(direct)) return direct; } catch (e) {}
  var bases = ["/private/var/containers/Bundle/Application", "/var/containers/Bundle/Application"];
  for (var b = 0; b < bases.length; b++) {
    var names;
    try { names = fsReadDir(bases[b]); } catch (e) { continue; }
    if (!names) continue;
    for (var i = 0; i < names.length; i++) {
      var nm = String(names[i]);
      if (nm.indexOf(".jbroot-") !== 0) continue;
      var p = bases[b] + "/" + nm + "/var/mobile/Documents/com.fluoxetine.luros/sessions";
      try { if (fsExists(p)) return p; } catch (e2) {}
    }
  }
  return null;
}

function n(v) { var x = Number(v); return isFinite(x) && x > 0 ? x : 0; }
function pad(v) { return (v < 10 ? "0" : "") + v; }
function localDay(iso) {
  var d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
function emptySums() { return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 }; }
function addSums(a, b) {
  a.input += n(b.input); a.output += n(b.output);
  a.cacheRead += n(b.cacheRead); a.cacheWrite += n(b.cacheWrite);
  a.calls += n(b.calls);
  return a;
}
function sumTotal(s) { return n(s.input) + n(s.output) + n(s.cacheRead) + n(s.cacheWrite); }
function costOf(s, p) {
  if (!p) return 0;
  return (n(s.input) / 1e6) * n(p.input) + (n(s.output) / 1e6) * n(p.output) +
         (n(s.cacheRead) / 1e6) * n(p.cacheRead) + (n(s.cacheWrite) / 1e6) * n(p.cacheWrite);
}
function normKey(s) { return String(s || "").toLowerCase().replace(/\./g, "-").replace(/\s+/g, ""); }
function shortKey(s) { var k = normKey(s); var i = k.lastIndexOf("/"); return i >= 0 ? k.slice(i + 1) : k; }
function fmt(v) {
  var x = n(v);
  if (x >= 1000000) return (Math.round(x / 100000) / 10) + "M";
  if (x >= 1000) return (Math.round(x / 100) / 10) + "k";
  return String(Math.round(x));
}

exports.activate = function (ctx) {
  fsExists = function (p) { try { return !!ctx.fs.exists(p); } catch (e) { return false; } };
  fsReadDir = function (p) { try { return ctx.fs.readDir(p); } catch (e) { return null; } };
  fsReadFile = function (p) { try { return ctx.fs.readFile(p); } catch (e) { return null; } };

  SESSIONS = resolveSessions();

  var cache = ctx.storage.get(CACHE_KEY);
  if (!cache || typeof cache !== "object" || cache.version !== CACHE_VERSION) {
    cache = { version: CACHE_VERSION, files: {}, lastScan: 0 };
  }
  if (!cache.files || typeof cache.files !== "object") cache.files = {};

  function persist() { try { ctx.storage.set(CACHE_KEY, cache); } catch (e) {} }
  function sleep(ms) {
    return new Promise(function (res) {
      try {
        if (ctx.service && typeof ctx.service.setTimeout === "function") { ctx.service.setTimeout(res, ms || 0); return; }
      } catch (e) {}
      if (typeof setTimeout === "function") { setTimeout(res, ms || 0); return; }
      res();
    });
  }

  function readJSON(path) {
    try { if (!fsExists(path)) return null; var t = fsReadFile(path); return t ? JSON.parse(t) : null; }
    catch (e) { return null; }
  }

  // ---- 模型价格库 ----
  var priceIndex = null;

  function buildPriceIndex() {
    if (priceIndex) return priceIndex;
    priceIndex = {};
    if (ctx.config.get("useModelPrices") === false) return priceIndex;
    var root = SESSIONS ? SESSIONS.replace(/\/sessions$/, "") : null;
    if (!root) return priceIndex;
    var data = readJSON(root + "/ModelData/models.json");
    var models = data && data.models;
    if (!models) return priceIndex;

    var groups = {};
    Object.keys(models).forEach(function (prov) {
      var group = models[prov] || {};
      Object.keys(group).forEach(function (key) {
        var m = group[key] || {};
        var c = m.cost || {};
        if (c.input == null && c.output == null) return;
        var rec = {
          input: n(c.input), output: n(c.output),
          cacheRead: n(c.cacheRead), cacheWrite: n(c.cacheWrite),
          provider: prov, label: String(m.name || key)
        };
        [normKey(key), shortKey(key)].forEach(function (k) {
          if (!groups[k]) groups[k] = [];
          groups[k].push(rec);
        });
      });
    });

    Object.keys(groups).forEach(function (k) {
      var uniq = [], seen = {};
      groups[k].forEach(function (r) {
        var sig = [r.input, r.output, r.cacheRead, r.cacheWrite].join("|");
        if (seen[sig]) return;
        seen[sig] = 1;
        uniq.push(r);
      });
      uniq.sort(function (a, b) { return a.input - b.input; });
      var mid = uniq[Math.floor((uniq.length - 1) / 2)];
      mid.sources = uniq.length;
      priceIndex[k] = mid;
    });
    return priceIndex;
  }

  function manualPrice() {
    var pin = Number(ctx.config.get("priceInput"));
    var pout = Number(ctx.config.get("priceOutput"));
    var pcache = Number(ctx.config.get("priceCache"));
    var cur = ctx.config.get("currency");
    return {
      input: isFinite(pin) ? pin : 1,
      output: isFinite(pout) ? pout : 2,
      cacheRead: isFinite(pcache) ? pcache : 0.1,
      cacheWrite: isFinite(pcache) ? pcache : 0.1,
      provider: "manual", label: "手填价格", matched: false,
      currency: cur ? String(cur) : "$"
    };
  }

  function resolvePrice(model) {
    var idx = buildPriceIndex();
    var hit = idx[shortKey(model)] || idx[normKey(model)] || null;
    if (hit) {
      return {
        input: hit.input, output: hit.output, cacheRead: hit.cacheRead, cacheWrite: hit.cacheWrite,
        provider: hit.provider, label: hit.label, matched: true, currency: "$"
      };
    }
    return manualPrice();
  }

  // ---- 会话目录 ----
  function listSessions() {
    var out = [];
    var entries = fsReadDir(SESSIONS);
    if (!entries) return out;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var name = typeof e === "string" ? e : (e && (e.name || e.path || e.fileName));
      if (!name) continue;
      name = String(name).replace(/\/+$/, "");
      if (name === "." || name === "..") continue;
      if (name.indexOf("/") >= 0) name = name.slice(name.lastIndexOf("/") + 1);
      out.push(name);
    }
    return out;
  }

  // ---- 文件签名：一次 stat 拿到全部会话的 mtime/size，避免把 290MB 日志读进内存 ----
  function statBinary() {
    var cands = [];
    var idx = SESSIONS ? SESSIONS.indexOf("/var/mobile/Documents/com.fluoxetine.luros") : -1;
    if (idx > 0) cands.push(SESSIONS.slice(0, idx) + "/usr/bin/stat");
    cands.push("/var/jb/usr/bin/stat", "/usr/bin/stat", "stat");
    for (var i = 0; i < cands.length; i++) {
      if (cands[i].indexOf("/") === 0) { if (fsExists(cands[i])) return cands[i]; }
      else return cands[i];
    }
    return null;
  }

  async function statSigs(ids) {
    if (!ctx.exec || typeof ctx.exec.run !== "function") return null;
    var bin = statBinary();
    if (!bin) return null;
    var out = {}, CH = 32, i = 0;
    while (i < ids.length) {
      var chunk = ids.slice(i, i + CH);
      var args = ["-c", "%Y\t%s\t%n"];
      chunk.forEach(function (id) {
        args.push(SESSIONS + "/" + id + "/events.jsonl");
        args.push(SESSIONS + "/" + id + "/session.json");
      });
      var r;
      try { r = ctx.exec.run(bin, args, { timeoutMs: 8000 }); }
      catch (e) { return null; }
      if (r && typeof r.then === "function") { try { r = await r; } catch (e2) { return null; } }
      var text = typeof r === "string" ? r : (r && (r.stdout || r.output || ""));
      if (!text) return null;
      text.split("\n").forEach(function (line) {
        if (!line) return;
        var p = line.split("\t");
        if (p.length < 3) return;
        var path = p[2];
        var cut = path.lastIndexOf("/");
        if (cut < 0) return;
        var dir = path.slice(0, cut);
        var id = dir.slice(dir.lastIndexOf("/") + 1);
        out[id] = (out[id] || "") + "|" + p[0] + ":" + p[1];
      });
      i += CH;
    }
    return Object.keys(out).length ? out : null;
  }

  // ---- 解析一个会话 ----
  function modelOf(provider) {
    if (!provider || typeof provider !== "object") return "";
    if (provider.stored && provider.stored.model) return String(provider.stored.model);
    if (provider.model) return String(provider.model);
    var keys = Object.keys(provider);
    for (var i = 0; i < keys.length; i++) {
      var sub = provider[keys[i]];
      if (sub && typeof sub === "object" && sub.model) return String(sub.model);
    }
    return "";
  }

  function parseSession(id, text) {
    var sums = emptySums(), days = {}, context = null, lastDate = "";
    var lines = text.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || line.indexOf("usage") === -1) continue;
      var obj;
      try { obj = JSON.parse(line); } catch (e) { continue; }
      var ev = obj && obj.event;
      if (!ev) continue;
      if (obj.date && obj.date > lastDate) lastDate = obj.date;
      if (ev.usage) {
        addSums(sums, ev.usage);
        sums.calls += 1;
        var d = localDay(obj.date) || "unknown";
        if (!days[d]) days[d] = emptySums();
        addSums(days[d], ev.usage);
        days[d].calls += 1;
      } else if (ev.contextUsage) {
        var t = n(ev.contextUsage.tokens), w = n(ev.contextUsage.window);
        if (t > 0) context = { tokens: t, window: w };
      }
    }
    var keys = Object.keys(days).sort();
    if (keys.length > 40) for (var k = 0; k < keys.length - 40; k++) delete days[keys[k]];

    var meta = readJSON(SESSIONS + "/" + id + "/session.json") || {};
    var project = meta.project || {};
    return {
      sums: sums, days: days, context: context, lastDate: lastDate,
      projectId: String(project.id || "unknown"),
      projectName: String(project.name || "未命名项目"),
      model: modelOf(meta.provider) || "未知模型"
    };
  }

  // ---- 扫描：分片、可让出事件循环，进度写到 progress ----
  var scanPromise = null;

  async function doScan(force) {
    progress = {
      active: true, phase: "listing", done: 0, total: 0, cached: 0,
      current: "", startedAt: Date.now(), finishedAt: 0, error: null, sigMode: false
    };
    try {
      SESSIONS = resolveSessions() || SESSIONS;
      priceIndex = null;
      if (!SESSIONS) { progress.error = "找不到 Luros 会话目录"; return; }

      var ids = listSessions();
      var alive = {};
      ids.forEach(function (id) { alive[id] = 1; });
      Object.keys(cache.files).forEach(function (id) { if (!alive[id]) delete cache.files[id]; });
      progress.total = ids.length;
      await sleep(0);

      progress.phase = "stat";
      var sigs = null;
      try { sigs = await statSigs(ids); } catch (e) { sigs = null; }
      progress.sigMode = !!sigs;
      await sleep(0);

      var dirty = [];
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var hit = cache.files[id];
        var sig = sigs ? sigs[id] : null;
        if (force || !hit || !sig || hit.sig !== sig) dirty.push(id);
        else progress.cached += 1;
      }

      progress.total = dirty.length;
      progress.phase = dirty.length ? "parsing" : "done";

      for (var j = 0; j < dirty.length; j++) {
        var sid = dirty[j];
        progress.current = sid;
        try {
          var file = SESSIONS + "/" + sid + "/events.jsonl";
          if (fsExists(file)) {
            var text = fsReadFile(file);
            if (text != null) {
              var rec = parseSession(sid, text);
              rec.sig = sigs ? (sigs[sid] || "") : "";
              cache.files[sid] = rec;
            }
          } else if (cache.files[sid]) {
            delete cache.files[sid];
          }
        } catch (e) {}
        progress.done = j + 1;
        if (j % 5 === 4) persist();
        await sleep(0);
      }

      cache.lastScan = Date.now();
      persist();
    } catch (e) {
      progress.error = String(e);
    } finally {
      progress.active = false;
      if (progress.phase !== "done") progress.phase = progress.error ? "error" : "done";
      progress.finishedAt = Date.now();
      progress.current = "";
    }
  }

  function scan(force) {
    if (scanPromise) return scanPromise;
    scanPromise = doScan(!!force).then(function () { scanPromise = null; },
                                        function () { scanPromise = null; });
    return scanPromise;
  }

  // ---- 聚合（只读缓存，不碰磁盘） ----
  function hitRate(s) {
    var denom = n(s.cacheRead) + n(s.input);
    return denom > 0 ? n(s.cacheRead) / denom : 0;
  }

  function collect() {
    var out = [];
    Object.keys(cache.files).forEach(function (id) {
      var rec = cache.files[id];
      if (!rec || !rec.sums) return;
      if (sumTotal(rec.sums) <= 0) return;
      var price = resolvePrice(rec.model);
      out.push({
        id: id,
        projectId: rec.projectId || "unknown",
        projectName: rec.projectName || "未命名项目",
        model: rec.model || "未知模型",
        sums: rec.sums,
        days: rec.days || {},
        context: rec.context || null,
        lastDate: rec.lastDate || "",
        price: price,
        cost: costOf(rec.sums, price)
      });
    });
    return out;
  }

  function aggregate(list) {
    var total = emptySums(), cost = 0, days = {}, models = {}, projects = {}, unpriced = 0;
    list.forEach(function (s) {
      addSums(total, s.sums);
      cost += s.cost;
      if (!s.price.matched) unpriced += 1;

      var p = projects[s.projectId];
      if (!p) { p = { name: s.projectName, sums: emptySums(), cost: 0, lastDate: s.lastDate }; projects[s.projectId] = p; }
      addSums(p.sums, s.sums);
      p.cost += s.cost;
      if (s.lastDate > p.lastDate) p.lastDate = s.lastDate;

      var m = models[s.model];
      if (!m) { m = { sums: emptySums(), cost: 0, price: s.price }; models[s.model] = m; }
      addSums(m.sums, s.sums);
      m.cost += s.cost;

      Object.keys(s.days).forEach(function (day) {
        if (!days[day]) days[day] = { sums: emptySums(), cost: 0 };
        addSums(days[day].sums, s.days[day]);
        days[day].cost += costOf(s.days[day], s.price);
      });
    });
    return { total: total, cost: cost, days: days, models: models, projects: projects, unpriced: unpriced };
  }

  function payload(scope) {
    var all = collect();

    var currentId = null, currentDate = "";
    all.forEach(function (s) {
      if (s.lastDate > currentDate || (s.lastDate === currentDate && currentId === null)) {
        currentDate = s.lastDate;
        currentId = s.projectId;
      }
    });

    var projectMap = {};
    all.forEach(function (s) {
      var p = projectMap[s.projectId];
      if (!p) { p = { id: s.projectId, name: s.projectName, lastDate: s.lastDate, tokens: 0 }; projectMap[s.projectId] = p; }
      p.tokens += sumTotal(s.sums);
      if (s.lastDate > p.lastDate) p.lastDate = s.lastDate;
    });
    var projectList = Object.keys(projectMap).map(function (k) { return projectMap[k]; })
      .sort(function (a, b) { return (b.lastDate || "").localeCompare(a.lastDate || ""); });

    var selected = (scope && scope !== "all") ? String(scope) : (scope === "all" ? "all" : currentId);
    if (selected !== "all" && !projectMap[selected]) selected = currentId;

    var list = selected === "all" ? all : all.filter(function (s) { return s.projectId === selected; });
    var agg = aggregate(list);

    var maxDay = 1;
    var series = [];
    var now = new Date();
    for (var d = 13; d >= 0; d--) {
      var day = new Date(now.getTime() - d * 86400000);
      var key = day.getFullYear() + "-" + pad(day.getMonth() + 1) + "-" + pad(day.getDate());
      var bucket = agg.days[key] || { sums: emptySums(), cost: 0 };
      var t = sumTotal(bucket.sums);
      if (t > maxDay) maxDay = t;
      series.push({ label: (day.getMonth() + 1) + "/" + day.getDate(), total: t, cost: bucket.cost });
    }
    series.forEach(function (s) { s.ratio = maxDay > 0 ? s.total / maxDay : 0; });

    var maxProject = 1;
    var keys = Object.keys(agg.projects);
    keys.forEach(function (k) { if (sumTotal(agg.projects[k].sums) > maxProject) maxProject = sumTotal(agg.projects[k].sums); });
    var projects = keys.map(function (k) {
      var p = agg.projects[k];
      return { name: p.name, tokens: sumTotal(p.sums), cost: p.cost,
               calls: n(p.sums.calls), ratio: sumTotal(p.sums) / maxProject };
    }).sort(function (a, b) { return b.tokens - a.tokens; });

    var models = Object.keys(agg.models).map(function (k) {
      var m = agg.models[k];
      return {
        name: k, total: sumTotal(m.sums), cost: m.cost, calls: n(m.sums.calls),
        priced: !!m.price.matched, provider: m.price.provider,
        unit: { input: m.price.input, output: m.price.output, cache: m.price.cacheRead }
      };
    }).sort(function (a, b) { return b.total - a.total; });

    var today = agg.days[localDay(null)] || { sums: emptySums(), cost: 0 };
    var active = list.slice().sort(function (a, b) { return (b.lastDate || "").localeCompare(a.lastDate || ""); })[0];

    return {
      ok: true,
      scope: selected,
      scopeName: selected === "all" ? "全部项目" : (projectMap[selected] ? projectMap[selected].name : "—"),
      currentProjectId: currentId,
      projects: projectList,
      currency: "$",
      total: {
        tokens: sumTotal(agg.total), input: n(agg.total.input), output: n(agg.total.output),
        cacheRead: n(agg.total.cacheRead), calls: n(agg.total.calls), cost: agg.cost
      },
      today: {
        tokens: sumTotal(today.sums), input: n(today.sums.input), output: n(today.sums.output),
        cacheRead: n(today.sums.cacheRead), calls: n(today.sums.calls), cost: today.cost
      },
      hitRate: hitRate(agg.total),
      todayHitRate: hitRate(today.sums),
      unpriced: agg.unpriced,
      days: series,
      models: models,
      sessions: list.length,
      cachedSessions: Object.keys(cache.files).length,
      lastScan: cache.lastScan || 0,
      refreshedAt: new Date().toISOString(),
      active: active ? {
        project: active.projectName, model: active.model,
        contextTokens: active.context ? active.context.tokens : 0,
        contextWindow: active.context ? active.context.window : 0
      } : null
    };
  }

  function progressInfo() {
    var total = progress.total || 0, done = progress.done || 0;
    return {
      ok: true,
      active: !!progress.active,
      phase: progress.phase,
      done: done,
      total: total,
      cached: progress.cached || 0,
      current: progress.current || "",
      percent: total > 0 ? Math.min(1, done / total) : 0,
      indeterminate: progress.phase === "stat" || progress.phase === "listing",
      sigMode: !!progress.sigMode,
      startedAt: progress.startedAt,
      finishedAt: progress.finishedAt,
      error: progress.error || null,
      lastScan: cache.lastScan || 0,
      cachedSessions: Object.keys(cache.files).length
    };
  }

  function money(cur, v) {
    var x = Number(v) || 0;
    if (x >= 1000) return cur + (Math.round(x / 10) / 100) + "k";
    return cur + x.toFixed(x < 10 ? 3 : 2);
  }

  function cardHTML(p) {
    return "<div style='padding:12px;font-family:-apple-system'>" +
      "<div style='font-size:11px;color:var(--luros-muted);margin-bottom:2px'>" + String(p.scopeName) + "</div>" +
      "<div style='display:flex;align-items:baseline;gap:8px'>" +
      "<div style='font-size:26px;font-weight:700'>" + fmt(p.total.tokens) + "</div>" +
      "<div style='font-size:12px;color:var(--luros-muted)'>tokens · 预估 " + money(p.currency, p.total.cost) + "</div></div>" +
      "<div style='display:flex;gap:12px;margin-top:8px;font-size:12px;color:var(--luros-muted)'>" +
      "<span>输入 " + fmt(p.total.input) + "</span><span>输出 " + fmt(p.total.output) + "</span>" +
      "<span>缓存命中 " + Math.round(p.hitRate * 1000) / 10 + "%</span></div>" +
      "<div style='margin-top:8px;font-size:12px;color:var(--luros-muted)'>今日 " + fmt(p.today.tokens) +
      " · " + money(p.currency, p.today.cost) + " · " + (Math.round(Number(p.sessions) || 0)) + " 个会话</div></div>";
  }

  ctx.tools.register({
    name: "project_token_usage",
    description: "统计当前项目（或指定项目）的 Token 用量与费用：总量、今日、输入/输出/缓存、缓存命中率、近十四天趋势；价格取自内置模型价格库。",
    parameters: {
      type: "object",
      properties: {
        projectId: { type: "string", description: "项目 ID；留空为当前项目，all 表示全部项目" }
      }
    },
    handler: async function (args) {
      // 缓存太旧或为空时先做一次增量扫描，避免给出过期数字。
      if (!Object.keys(cache.files).length || (Date.now() - (cache.lastScan || 0)) > 60000) {
        await scan(false);
      }
      var p = payload(args && args.projectId);
      return {
        text: p.scopeName + "：" + fmt(p.total.tokens) + " tokens，预估 " + money(p.currency, p.total.cost) +
              "，缓存命中 " + Math.round(p.hitRate * 1000) / 10 + "%（今日 " + money(p.currency, p.today.cost) + "）。",
        card: { title: "项目 Token 用量", height: 214, html: cardHTML(p) }
      };
    }
  });

  if (ctx.pet && typeof ctx.pet.registerAction === "function") {
    ctx.pet.registerAction({
      id: "token_usage",
      title: "Token",
      icon: "chart.bar.xaxis",
      handler: function () {
        var p = payload(null);
        var text = "今日 " + fmt(p.today.tokens) + " · " + money(p.currency, p.today.cost) +
                   " · 命中 " + Math.round(p.todayHitRate * 1000) / 10 + "%";
        if (typeof ctx.pet.showBubble === "function") ctx.pet.showBubble(text, 5);
        return text;
      }
    });
  }

  ctx.ui.onMessage(async function (method, params) {
    try {
      var scope = params && params.scope;
      if (method === "snapshot") return payload(scope);
      if (method === "stats") {
        if (!Object.keys(cache.files).length) await scan(false);
        return payload(scope);
      }
      if (method === "progress") return progressInfo();
      if (method === "scan") {
        var started = !scanPromise;
        scan(!!(params && params.force));
        return { ok: true, started: started, info: progressInfo() };
      }
      if (method === "rescan") {
        scan(true);
        return { ok: true, started: true, info: progressInfo() };
      }
      return { error: "unknown method" };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  // 启动时不做全量扫描：先用缓存出图，后台补一次增量扫描。
  try {
    var p0 = payload(null);
    ctx.log.info("Token usage v1.2.0 ready: sessions=" + Object.keys(cache.files).length +
      (cache.files[Object.keys(cache.files)[0]] ? "" : "") + ", lastScan=" +
      (cache.lastScan ? new Date(cache.lastScan).toISOString() : "never") +
      ", current=[" + p0.scopeName + "] " + fmt(p0.total.tokens) + " tokens");
  } catch (e) {
    ctx.log.error("Token usage init: " + e);
  }
  sleep(50).then(function () { return scan(false); })
    .then(function () {
      var pr = progressInfo();
      var p = payload(null);
      ctx.log.info("Token scan done in " + ((pr.finishedAt - pr.startedAt) / 1000).toFixed(1) + "s: parsed=" +
        pr.done + "/" + pr.total + ", cached=" + pr.cached + ", sig=" + (pr.sigMode ? "stat" : "fallback") +
        ", total=[" + p.scopeName + "] " + fmt(p.total.tokens) + " tokens" + (pr.error ? (", error=" + pr.error) : ""));
    })
    .catch(function (e) { ctx.log.error("Token scan: " + e); });
};

exports.deactivate = function () {};