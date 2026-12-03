// 项目 Token 用量：读取 Luros 会话事件里的 usage，默认只看当前项目，价格取自 ModelData/models.json。
var SESSIONS = null;
var CACHE_KEY = "scan";
var ctx_exists = function () { return false; };
var ctx_readDir = function () { return null; };

function resolveSessions() {
  var direct = "/var/mobile/Documents/com.fluoxetine.luros/sessions";
  try { if (ctx_exists(direct)) return direct; } catch (e) {}
  var bases = ["/private/var/containers/Bundle/Application", "/var/containers/Bundle/Application"];
  for (var b = 0; b < bases.length; b++) {
    var names;
    try { names = ctx_readDir(bases[b]); } catch (e) { continue; }
    if (!names) continue;
    for (var i = 0; i < names.length; i++) {
      var nm = String(names[i]);
      if (nm.indexOf(".jbroot-") !== 0) continue;
      var p = bases[b] + "/" + nm + "/var/mobile/Documents/com.fluoxetine.luros/sessions";
      try { if (ctx_exists(p)) return p; } catch (e2) {}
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
  ctx_exists = function (p) { try { return !!ctx.fs.exists(p); } catch (e) { return false; } };
  ctx_readDir = function (p) { try { return ctx.fs.readDir(p); } catch (e) { return null; } };

  var cache = ctx.storage.get(CACHE_KEY);
  if (!cache || typeof cache !== "object") cache = { files: {} };
  if (!cache.files || typeof cache.files !== "object") cache.files = {};
  // 缓存结构变更时强制重解析（旧缓存的 calls 计数为 0）。
  if (cache.version !== 2) cache = { files: {}, version: 2 };

  function persist() { ctx.storage.set(CACHE_KEY, cache); }

  function readJSON(path) {
    try { if (!ctx.fs.exists(path)) return null; return JSON.parse(ctx.fs.readFile(path)); }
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

  function priceFor(model) {
    var idx = buildPriceIndex();
    return idx[shortKey(model)] || idx[normKey(model)] || null;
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
    var hit = priceFor(model);
    if (hit) {
      return {
        input: hit.input, output: hit.output, cacheRead: hit.cacheRead, cacheWrite: hit.cacheWrite,
        provider: hit.provider, label: hit.label, matched: true, currency: "$"
      };
    }
    return manualPrice();
  }

  // ---- 会话 ----
  function listSessions() {
    var out = [];
    var entries = ctx_readDir(SESSIONS);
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

  function parseSession(id) {
    var file = SESSIONS + "/" + id + "/events.jsonl";
    if (!ctx.fs.exists(file)) return null;
    var text;
    try { text = ctx.fs.readFile(file); } catch (e) { return null; }
    var hit = cache.files[id];
    if (hit && hit.len === text.length && hit.sums) return hit;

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

    var rec = { len: text.length, sums: sums, days: days, context: context, lastDate: lastDate };
    cache.files[id] = rec;
    return rec;
  }

  // provider 里可能是 stored / openAICompatible / 其它形态，统一挖出 model。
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

  function sessionMeta(id) {
    var meta = readJSON(SESSIONS + "/" + id + "/session.json") || {};
    var project = meta.project || {};
    return {
      id: id,
      projectId: String(project.id || "unknown"),
      projectName: String(project.name || "未命名项目"),
      model: modelOf(meta.provider) || "未知模型"
    };
  }

  function collect() {
    SESSIONS = resolveSessions() || SESSIONS;
    priceIndex = null;
    var ids = SESSIONS ? listSessions() : [];
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var rec = parseSession(id);
      if (!rec) continue;
      if (sumTotal(rec.sums) <= 0) continue;
      var meta = sessionMeta(id);
      var price = resolvePrice(meta.model);
      out.push({
        id: id,
        projectId: meta.projectId,
        projectName: meta.projectName,
        model: meta.model,
        sums: rec.sums,
        days: rec.days,
        context: rec.context,
        lastDate: rec.lastDate,
        price: price,
        cost: costOf(rec.sums, price)
      });
    }
    return out;
  }

  function hitRate(s) {
    var denom = n(s.cacheRead) + n(s.input);
    return denom > 0 ? n(s.cacheRead) / denom : 0;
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

    // 最近有活动的会话所在项目 = 当前项目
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

    persist();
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
      active: active ? {
        project: active.projectName, model: active.model,
        contextTokens: active.context ? active.context.tokens : 0,
        contextWindow: active.context ? active.context.window : 0
      } : null,
      updatedAt: new Date().toISOString()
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
    handler: function (args) {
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

  ctx.ui.onMessage(function (method, params) {
    if (method === "stats") return payload(params && params.scope);
    if (method === "rescan") {
      cache = { files: {} };
      priceIndex = null;
      persist();
      return payload(params && params.scope);
    }
    return { error: "unknown method" };
  });

  try {
    var probe = payload(null);
    var miss = probe.models.filter(function (m) { return !m.priced; }).map(function (m) { return m.name; });
    ctx.log.info("Token usage ready for [" + probe.scopeName + "]: " + fmt(probe.total.tokens) +
      " tokens, cost " + money(probe.currency, probe.total.cost) + ", hit " +
      Math.round(probe.hitRate * 1000) / 10 + "%, calls=" + probe.total.calls + ", sessions=" + probe.sessions +
      (miss.length ? (", unpriced=[" + miss.join(", ") + "]") : ""));
  } catch (e) {
    ctx.log.error("Token scan failed: " + e);
  }
};

exports.deactivate = function () {};
