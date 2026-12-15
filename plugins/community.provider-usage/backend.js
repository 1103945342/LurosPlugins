// 服务商用量 · 在聊天输入框旁显示“当前正在使用的服务商”的余额/配额窗口。
//
// 数据源：
//   1) “当前在用哪一家” — Luros 的偏好：chat.selectedID（问 cfprefsd，实时）
//      + composer.modelSelection.conversation.<id>（偏好文件里，带 provider/storeID）。
//   2) 用量 — Luros 自己的配额缓存 <DataRoot>/Quota/pools.json（只读，不联网）。

var ctx = null;
var POOLS_REL = "Quota/pools.json";
var SESSIONS_REL = "sessions";
var PLUGIN_REL = "Plugins/community.provider-usage";
var DOMAIN = "com.fluoxetine.luros";
var PREFS_REL = "Library/Preferences/com.fluoxetine.luros.plist";

var poolsPath = null;
var sessionsPath = null;
var state = { items: [], current: null, mode: "none", scannedAt: 0, selection: null, chatID: "" };
var showInComposer = true;
var ringStyle = false;
var lastComposerKey = "";
var prefsVia = "";
var prefsLogged = false;
var ticks = [];
var lastPick = "";

var prefs = { at: 0, value: null };
var chatDetect = { at: 0, value: null };

var PROVIDER_NAMES = {
  openAICompatible: "中继 API",
  openAICodex: "Codex",
  antigravity: "Antigravity",
  anthropic: "Claude",
  anthropicOAuth: "Claude",
  openAI: "OpenAI",
  google: "Gemini",
  deepSeek: "DeepSeek",
  openRouter: "OpenRouter",
  stored: "自定义",
  zai: "智谱",
  zaiCodingCN: "智谱",
  kimiCoding: "Kimi Code",
  kimiCodingGlobal: "Kimi Code",
  xai: "Grok",
  githubCopilot: "Copilot",
  cursor: "Cursor",
  qoder: "Qoder",
  trae: "Trae",
  traeIntl: "Trae",
  openCodeGo: "OpenCode",
  openCodeZen: "OpenCode"
};

var STATUS_TEXT = {
  available: "可用",
  exhausted: "已用尽",
  cooldown: "冷却中",
  circuitBroken: "已暂停",
  unsupported: "无用量接口",
  error: "出错"
};

function safe(fn, dflt) { try { return fn(); } catch (e) { return dflt; } }

// ---------- 小工具 ----------

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function b64ToUtf8(raw) {
  var s = String(raw || "").replace(/[^A-Za-z0-9+\/=]/g, "");
  var bytes = [];
  var buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (c === "=") break;
    var v = B64.indexOf(c);
    if (v < 0) continue;
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 0xff); }
  }
  return utf8Of(bytes);
}

function utf8Of(bytes) {
  var out = "", k = 0;
  while (k < bytes.length) {
    var b = bytes[k++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b < 0xe0) out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[k++] & 0x3f));
    else if (b < 0xf0) out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[k++] & 0x3f) << 6) | (bytes[k++] & 0x3f));
    else {
      var cp = ((b & 0x07) << 18) | ((bytes[k++] & 0x3f) << 12) | ((bytes[k++] & 0x3f) << 6) | (bytes[k++] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
    .replace(/&amp;/g, "&");
}

function num(v) {
  if (v === null || v === undefined || v === "") return null;
  var x = Number(String(v).replace(/[, ]/g, ""));
  return isFinite(x) ? x : null;
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

function providerKey(raw) {
  var s = String(raw || "");
  var dot = s.indexOf(".");
  return dot > 0 ? s.slice(0, dot) : s;
}

function providerName(raw) {
  var k = providerKey(raw);
  return PROVIDER_NAMES[k] || k || "服务商";
}

function hostOf(url) {
  var s = String(url || "");
  if (s.indexOf("://") < 0) return "";
  var m = s.match(/^[a-z]+:\/\/([^\/?#]+)/i);
  return (m ? m[1] : "").replace(/^www\./, "");
}

function money(v, currency) {
  if (v === null) return "—";
  var a = Math.abs(v);
  var text;
  if (a >= 100000) text = Math.round(v / 1000) + "k";
  else if (a >= 10000) text = (v / 1000).toFixed(1) + "k";
  else if (a >= 1000) text = (v / 1000).toFixed(2) + "k";
  else if (a >= 100) text = v.toFixed(0);
  else if (a >= 10) text = v.toFixed(1);
  else text = v.toFixed(2);
  if (currency === "USD") return "$" + text;
  if (currency === "CNY") return "¥" + text;
  return currency ? text + " " + currency : text;
}

function pctText(v) {
  if (v === null) return "—";
  var a = Math.abs(v);
  return (a >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + "%";
}

function relTime(iso) {
  if (!iso) return "未知";
  var t = Date.parse(iso);
  if (isNaN(t)) return "未知";
  var diff = Math.max(0, Date.now() - t) / 1000;
  if (diff < 90) return "刚才";
  if (diff < 3600) return Math.round(diff / 60) + " 分钟前";
  if (diff < 86400) return Math.round(diff / 3600) + " 小时前";
  return Math.round(diff / 86400) + " 天前";
}

function untilText(iso) {
  if (!iso) return "";
  var t = Date.parse(iso);
  if (isNaN(t)) return "";
  var diff = (t - Date.now()) / 1000;
  if (diff <= 0) return "即将重置";
  if (diff < 3600) return Math.round(diff / 60) + " 分钟后重置";
  if (diff < 86400) return Math.round(diff / 3600) + " 小时后重置";
  return Math.round(diff / 86400) + " 天后重置";
}

// ---------- 路径 ----------

function resolveInData(rel) {
  if (!ctx) return null;
  var roots = ["/var/mobile/Documents/com.fluoxetine.luros"];
  var bases = ["/private/var/containers/Bundle/Application", "/var/containers/Bundle/Application"];
  for (var b = 0; b < bases.length; b++) {
    var names = safe(function () { return ctx.fs.readDir(bases[b]); }, null);
    if (!names) continue;
    for (var i = 0; i < names.length; i++) {
      var nm = String(names[i]);
      if (nm.indexOf(".jbroot-") !== 0) continue;
      roots.push(bases[b] + "/" + nm + "/var/mobile/Documents/com.fluoxetine.luros");
    }
  }
  for (var r = 0; r < roots.length; r++) {
    var p = roots[r] + "/" + rel;
    if (safe(function () { return ctx.fs.exists(p); }, false)) return p;
  }
  return null;
}

// ---------- Luros 偏好 ----------

// 只解析我们需要的键：chat.selectedID / accountName.* / composer.modelSelection*
function parsePrefs(xml) {
  var res = { selectedID: "", selections: {}, names: {} };
  var re = /<key>([^<]+)<\/key>\s*(?:<string>([\s\S]*?)<\/string>|<data>([\s\S]*?)<\/data>)/g;
  var m;
  while ((m = re.exec(xml))) {
    var key = decodeEntities(m[1]);
    if (m[2] !== undefined) {
      var val = decodeEntities(m[2]);
      if (key === "chat.selectedID") res.selectedID = val.trim();
      else if (key.indexOf("accountName.") === 0) res.names[key.slice("accountName.".length)] = val;
    } else if (m[3] !== undefined && key.indexOf("composer.modelSelection") === 0) {
      var obj = safe(function () { return JSON.parse(b64ToUtf8(m[3])); }, null);
      if (obj && obj.provider) {
        var convKey = key.indexOf("composer.modelSelection.conversation.") === 0
          ? key.slice("composer.modelSelection.conversation.".length)
          : "*";
        res.selections[convKey] = obj;
      }
    }
  }
  return res;
}

async function readKey(key) {
  try {
    var r = await ctx.exec.run("defaults read " + DOMAIN + " " + String(key));
    var out = r ? String(r.stdout || "").trim() : "";
    if (!out || /^The domain/.test(out)) return null;
    return out;
  } catch (e) { return null; }
}

// 插件看到的是 jbroot 里的 /var/mobile，而不是系统的 /var/mobile
function mobileHomes() {
  var out = ["/var/mobile", "/private/var/mobile"];
  var bases = ["/private/var/containers/Bundle/Application", "/var/containers/Bundle/Application"];
  for (var b = 0; b < bases.length; b++) {
    var names = safe(function () { return ctx.fs.readDir(bases[b]); }, null);
    if (!names) continue;
    for (var i = 0; i < names.length; i++) {
      var nm = String(names[i]);
      if (nm.indexOf(".jbroot-") !== 0) continue;
      out.push(bases[b] + "/" + nm + "/var/mobile");
    }
  }
  return out;
}

function prefsSource() {
  var homes = mobileHomes();
  for (var i = 0; i < homes.length; i++) {
    var p = homes[i] + "/" + PREFS_REL;
    if (safe(function () { return ctx.fs.exists(p); }, false)) return p;
  }
  return null;
}

// 二进制 plist 读不出来：拷一份到插件目录，plutil 转 XML，再读文本
async function readPrefsXml() {
  var src = prefsSource();
  if (!src) return null;
  var dir = safe(function () { return resolveInData(PLUGIN_REL); }, null);
  if (!dir) return null;
  var tmp = dir + "/prefs-copy.plist";
  try {
    var c = await ctx.exec.run("cp " + src + " " + tmp);
    if (!c || (c.exitCode !== undefined && c.exitCode !== 0)) return null;
    var r = await ctx.exec.run("plutil -convert xml1 " + tmp);
    if (!r || (r.exitCode !== undefined && r.exitCode !== 0)) return null;
    var xml = safe(function () { return ctx.fs.readFile(tmp); }, null);
    return xml ? String(xml) : null;
  } catch (e) {
    return null;
  } finally {
    safe(function () { ctx.fs.remove(tmp); });
  }
}

// 通过 cfprefsd 实时读整个域（icli prefs read）：当前聊天和它选中的服务商立刻就能拿到，
// 不用等偏好文件落盘。
async function readDomainLive() {
  try {
    var r = await ctx.exec.run("icli prefs read " + DOMAIN);
    var out = r ? String(r.stdout || "") : "";
    if (out.length < 20 || out.length > 900000) return null;
    var obj = JSON.parse(out);
    return obj && obj.values ? obj.values : null;
  } catch (e) { return null; }
}

function prefsFromValues(values) {
  var value = { selectedID: "", selections: {}, names: {} };
  function get(k) { return values && values[k] ? values[k].value : null; }
  var id = get("chat.selectedID");
  if (id) value.selectedID = String(id);
  var keys = [];
  if (value.selectedID) keys.push("composer.modelSelection.conversation." + value.selectedID);
  keys.push("composer.modelSelection");
  for (var i = 0; i < keys.length; i++) {
    var entry = values ? values[keys[i]] : null;
    if (!entry || !entry.value) continue;
    var json = entry.type === "data" ? b64ToUtf8(entry.value) : String(entry.value);
    var obj = safe(function () { return JSON.parse(json); }, null);
    if (obj && obj.provider) value.selections[keys[i] === "composer.modelSelection" ? "*" : value.selectedID] = obj;
  }
  for (var k in values) {
    if (k.indexOf("accountName.") === 0 && values[k] && values[k].type === "string") {
      value.names[k.slice(12)] = String(values[k].value);
    }
  }
  return value;
}
async function refreshPrefs(force) {
  var value = { selectedID: "", selections: {}, names: {} };
  var live = await readDomainLive();
  prefsVia = live ? "icli" : "file";
  if (live) {
    value = safe(function () { return prefsFromValues(live); }, value);
  } else {
    var xml = await readPrefsXml();
    if (xml) {
      var parsed = safe(function () { return parsePrefs(xml); }, null);
      if (parsed) { value.selectedID = parsed.selectedID; value.selections = parsed.selections; value.names = parsed.names; }
    }
    var idOnly = await readKey("chat.selectedID");
    if (idOnly) value.selectedID = String(idOnly).replace(/^["']|["']$/g, "").trim();
  }
  prefs.value = value;
  prefs.at = Date.now();
  if (!prefsLogged) {
    prefsLogged = true;
    safe(function () { ctx.log.info("prefs via " + prefsVia + " · 聊天 " + (value.selectedID || "?") + " · 选中 " + (value.selections[value.selectedID] ? value.selections[value.selectedID].provider : "?")); });
  }
  return value;
}

function selectionForCurrentChat(p) {
  if (!p) return null;
  if (p.selectedID && p.selections[p.selectedID]) return p.selections[p.selectedID];
  return p.selections["*"] || null;
}

// ---------- 配额池 → 视图 ----------

function viewOf(pool, names) {
  var s = pool.snapshot || {};
  var kind = s.kind || "balance";
  var status = s.status || "available";
  var provider = s.provider || "";
  var host = hostOf(pool.endpointKey) || hostOf(s.billingURL) || "";
  var custom = names && names[provider] ? String(names[provider]) : "";
  var account = custom || s.accountLabel || "";
  if (!custom && account && account === host) account = "";
  var view = {
    id: pool.poolID,
    provider: provider,
    providerName: providerName(provider),
    providerKey: providerKey(provider),
    label: account || host || providerName(provider),
    custom: custom,
    host: host,
    kind: kind,
    status: status,
    statusText: STATUS_TEXT[status] || status,
    updatedAt: s.updatedAt || pool.lastManualRefreshAt || "",
    updatedText: relTime(s.updatedAt || pool.lastManualRefreshAt),
    badgeText: "—",
    valueText: "—",
    progress: null,
    color: "gray",
    lines: []
  };

  var balances = s.balances || [];
  var windows = s.windows || [];

  // 订阅类（window）看窗口：即使它同时带一个 0 积分余额，也用窗口说话
  var useWindows = windows.length > 0 && (kind === "window" || WindowsFirst(windows, balances));

  if (useWindows) {
    var worst = null, worstUsed = -1;
    for (var w = 0; w < windows.length; w++) {
      var u = num(windows[w].usedPercent);
      if (u === null) u = 0;
      if (u > worstUsed) { worstUsed = u; worst = windows[w]; }
    }
    if (worst) {
      var usedPct = Math.max(0, Math.min(100, worstUsed));
      view.progress = clamp01((100 - usedPct) / 100);
      view.badgeText = pctText(100 - usedPct);
      view.valueText = worst.label + " 已用 " + pctText(usedPct);
      for (var k = 0; k < windows.length && k < 6; k++) {
        var it = windows[k];
        var iu = num(it.usedPercent);
        view.lines.push(it.label + "：已用 " + pctText(iu === null ? 0 : iu) + (it.resetsAt ? " · " + untilText(it.resetsAt) : ""));
      }
    }
  } else if (balances.length) {
    var b = null;
    for (var i = 0; i < balances.length; i++) { if (balances[i].isAvailable) { b = balances[i]; break; } }
    if (!b) b = balances[0];
    var remaining = num(b.remaining);
    var total = num(b.total);
    var used = num(b.used);
    if (total === null && used !== null && remaining !== null) total = used + remaining;
    view.badgeText = money(remaining, b.currency);
    view.valueText = b.isUnlimited ? "不限量" : view.badgeText;
    if (total !== null && total > 0 && remaining !== null) view.progress = clamp01(remaining / total);
    view.lines.push("余额 " + (b.isUnlimited ? "不限量" : money(remaining, b.currency)) +
      (total !== null && total > 0 ? " / " + money(total, b.currency) : "") +
      (b.currency ? " " + b.currency : (b.unitLabel ? " " + b.unitLabel : "")));
  }

  if (s.planName) view.lines.push("套餐 " + s.planName);
  if (status === "circuitBroken" || status === "unsupported" || status === "error") {
    view.badgeText = status === "circuitBroken" ? "暂停" : "—";
    view.progress = null;
  }
  if (status === "exhausted") view.progress = 0;

  if (status === "circuitBroken" || status === "unsupported" || status === "error" || status === "cooldown") {
    view.color = "gray";
  } else if (status === "exhausted") {
    view.color = "red";
  } else if (view.progress !== null) {
    if (view.progress <= 0.1) view.color = "red";
    else if (view.progress <= 0.3) view.color = "orange";
    else view.color = "green";
  } else {
    view.color = "teal";
  }
  if (s.errorSummary) view.lines.push(s.errorSummary);
  view.lines.push("状态 " + view.statusText + " · 更新于 " + view.updatedText);
  return view;
}

// 池子里有窗口就用窗口（订阅），纯积分余额才看余额
function WindowsFirst(windows, balances) {
  return windows.length > 0 && balances.length === 0;
}

function loadPools(names) {
  if (!poolsPath) {
    poolsPath = resolveInData(POOLS_REL);
    if (!poolsPath) return [];
  }
  var raw = safe(function () { return ctx.fs.readFile(poolsPath); }, null);
  if (!raw) return [];
  var list = safe(function () { return JSON.parse(String(raw)); }, null);
  if (!list || !list.length) return [];
  var views = [];
  for (var i = 0; i < list.length; i++) {
    var v = safe(function () { return viewOf(list[i], names); }, null);
    if (v) views.push(v);
  }
  return views;
}

// 兜底：最新会话里的服务商种类
function detectChatProvider() {
  if (Date.now() - chatDetect.at < 30000) return chatDetect.value;
  chatDetect.at = Date.now();
  chatDetect.value = null;
  if (!sessionsPath) sessionsPath = resolveInData(SESSIONS_REL);
  if (!sessionsPath) return null;
  var names = safe(function () { return ctx.fs.readDir(sessionsPath); }, null) || [];
  if (!names.length || names.length > 600) return null;
  var best = null;
  for (var i = 0; i < names.length; i++) {
    var nm = String(names[i]);
    if (nm.indexOf(".") === 0) continue;
    var raw = safe(function () { return ctx.fs.readFile(sessionsPath + "/" + nm + "/session.json"); }, null);
    if (!raw) continue;
    var obj = safe(function () { return JSON.parse(String(raw)); }, null);
    if (!obj || !obj.provider) continue;
    var created = String(obj.created || "");
    if (!best || created > best.created) {
      var key = Object.keys(obj.provider)[0];
      if (key) best = { created: created, key: providerKey(key), model: (obj.provider[key] || {}).model || "" };
    }
  }
  chatDetect.value = best;
  return best;
}

function freshness(view) { var t = Date.parse(view.updatedAt || ""); return isNaN(t) ? 0 : t; }

function rankFloat(view) {
  var s = view.status;
  if (s === "available") return 0;
  if (s === "exhausted") return 1;
  if (s === "cooldown") return 2;
  if (s === "error") return 3;
  return 4;
}

function freshest(list) {
  var copy = list.slice();
  copy.sort(function (a, b) {
    var d = rankFloat(a) - rankFloat(b);
    if (d) return d;
    return freshness(b) - freshness(a);
  });
  return copy[0] || null;
}

// 当前在用的服务商：偏好里这个聊天选中的账号 → 配额池
function pickCurrent(items, selection) {
  var i, cands = [];
  if (selection && items.length) {
    var wantProvider = String(selection.provider || "");
    var wantStore = String(selection.storeID || "");
    // 订阅账号先按 oauth:<storeID> 精确对上（同一种服务商可能有好几个账号）
    if (wantStore) {
      for (i = 0; i < items.length; i++) {
        if (items[i].id === "oauth:" + wantStore) return { item: items[i], mode: "selection" };
      }
    }
    for (i = 0; i < items.length; i++) {
      if (items[i].provider === wantProvider) return { item: items[i], mode: "selection" };
    }
    var pk = providerKey(wantProvider);
    for (i = 0; i < items.length; i++) {
      if (items[i].providerKey === pk) cands.push(items[i]);
    }
    if (cands.length) return { item: freshest(cands), mode: "selection" };
  }
  var chat = safe(function () { return detectChatProvider(); }, null);
  if (chat) {
    cands = [];
    for (i = 0; i < items.length; i++) {
      if (items[i].providerKey === chat.key) cands.push(items[i]);
    }
    if (cands.length) return { item: freshest(cands), mode: "session" };
  }
  var usable = [];
  for (i = 0; i < items.length; i++) {
    if (items[i].status === "available" || items[i].status === "exhausted") usable.push(items[i]);
  }
  return { item: freshest(usable.length ? usable : items), mode: items.length ? "auto" : "none" };
}

// ---------- 界面 ----------

function renderComposer() {
  var cur = state.current;
  if (!showInComposer || !cur || cur.status === "circuitBroken" || cur.status === "cooldown") {
    if (lastComposerKey !== null) {
      ctx.ui.composer.removeItem("provider_usage");
      lastComposerKey = null;
    }
    return;
  }
  var text = cur.badgeText;
  var key = [ringStyle, text, cur.label, cur.valueText, cur.statusText, cur.color, cur.progress].join("|");
  if (key === lastComposerKey) return;
  lastComposerKey = key;
  safe(function () {
    ctx.ui.composer.setItem({
      id: "provider_usage",
      kind: ringStyle ? "ring" : "badge",
      title: cur.label + (cur.host && cur.host !== cur.label ? "（" + cur.host + "）" : "") + " · " + (cur.valueText || cur.statusText),
      text: text,
      progress: cur.progress === null ? 0 : cur.progress,
      color: cur.color,
      order: 5,
      onTap: async function () {
        await refresh(true);
        return { openPanel: true };
      }
    });
  });
}

// 设置放在插件自己的面板里：这里只把以前加到 Luros 设置页的三行清掉
function cleanupOldSettings() {
  var ids = ["provider_usage_row", "provider_usage_composer_toggle", "provider_usage_ring_toggle"];
  for (var i = 0; i < ids.length; i++) {
    safe(function () { ctx.ui.settings.remove(ids[i]); });
  }
}

function scan() {
  var p = prefs.value;
  var names = p ? p.names : {};
  var selection = selectionForCurrentChat(p);
  var items = safe(function () { return loadPools(names); }, []);
  var pick = safe(function () { return pickCurrent(items, selection); }, { item: null, mode: "none" });
  state.items = items;
  state.current = pick.item;
  state.mode = pick.mode;
  state.selection = selection;
  state.chatID = p ? (p.selectedID || "") : "";
  state.scannedAt = Date.now();
  if (!poolsPath) poolsPath = resolveInData(POOLS_REL);
  var pickKey = (selection ? selection.provider : "-") + "|" + (state.current ? state.current.id : "-") + "|" + state.mode + "|" + prefsVia;
  if (pickKey !== lastPick) {
    lastPick = pickKey;
    safe(function () { ctx.log.info("pick " + pickKey + " · " + (state.current ? state.current.label : "无")); });
  }
  renderComposer();
  return state;
}

async function refresh(force) {
  await refreshPrefs(!!force);
  scan();
  return snapshot();
}

async function manualRefreshCurrent() {
  var p = await refreshPrefs(true);
  var sel = selectionForCurrentChat(p);
  if (!sel || !sel.provider) {
    scan();
    var emptySnap = snapshot();
    emptySnap.refreshResult = {
      ok: false,
      outcome: "failed",
      updated: false,
      rateLimited: false,
      message: "当前聊天未选择服务商账号"
    };
    return emptySnap;
  }
  if (!ctx || !ctx.quota || typeof ctx.quota.refresh !== "function") {
    scan();
    var unavailableSnap = snapshot();
    unavailableSnap.refreshResult = {
      ok: false,
      outcome: "failed",
      updated: false,
      rateLimited: false,
      provider: sel.provider,
      accountID: sel.storeID || "",
      message: "当前 Luros 运行时尚未开放 ctx.quota.refresh 原生配额查询接口"
    };
    return unavailableSnap;
  }
  var opts = {
    provider: String(sel.provider),
    chatID: p && p.selectedID ? String(p.selectedID) : ""
  };
  if (sel.storeID) opts.accountID = String(sel.storeID);
  var res;
  try {
    res = await ctx.quota.refresh(opts);
  } catch (e) {
    scan();
    var errSnap = snapshot();
    errSnap.refreshResult = {
      ok: false,
      outcome: "failed",
      updated: false,
      rateLimited: false,
      provider: opts.provider,
      accountID: opts.accountID || "",
      message: "查询失败：" + (e && e.message ? String(e.message) : String(e))
    };
    return errSnap;
  }
  scan();
  var out = snapshot();
  var outcome = res && res.outcome ? String(res.outcome) : "failed";
  if (outcome === "updated" && res && res.updated === true) {
    out.refreshResult = {
      ok: true,
      outcome: "updated",
      updated: true,
      rateLimited: false,
      provider: res.provider || opts.provider,
      accountID: res.accountID || opts.accountID || "",
      status: res.status || "",
      message: "已查到最新配额"
    };
  } else if (outcome === "rateLimited" || (res && res.rateLimited === true)) {
    var waitSec = res && res.retryAfterSeconds ? Math.max(1, Math.ceil(Number(res.retryAfterSeconds))) : null;
    out.refreshResult = {
      ok: false,
      outcome: "rateLimited",
      updated: false,
      rateLimited: true,
      retryAfterSeconds: waitSec,
      provider: (res && res.provider) || opts.provider,
      accountID: (res && res.accountID) || opts.accountID || "",
      message: waitSec ? ("请求过于频繁，请 " + waitSec + " 秒后再试") : ((res && res.error) ? String(res.error) : "已触发限频，请稍后再试")
    };
  } else if (outcome === "unsupported") {
    out.refreshResult = {
      ok: false,
      outcome: "unsupported",
      updated: false,
      rateLimited: false,
      provider: (res && res.provider) || opts.provider,
      accountID: (res && res.accountID) || opts.accountID || "",
      message: (res && res.error) ? String(res.error) : "当前服务商不支持在线查询配额"
    };
  } else {
    out.refreshResult = {
      ok: false,
      outcome: "failed",
      updated: false,
      rateLimited: false,
      provider: (res && res.provider) || opts.provider,
      accountID: (res && res.accountID) || opts.accountID || "",
      message: (res && res.error) ? String(res.error) : "配额查询失败"
    };
  }
  safe(function () {
    ctx.log.info("manualRefreshCurrent -> " + out.refreshResult.outcome + " (" + (out.refreshResult.provider || "?") + ":" + (out.refreshResult.accountID || "default") + ") " + out.refreshResult.message);
  });
  return out;
}

function snapshot() {
  var items = [];
  for (var i = 0; i < state.items.length; i++) {
    var v = state.items[i];
    items.push({
      id: v.id, label: v.label, host: v.host, providerName: v.providerName,
      kind: v.kind, status: v.status, statusText: v.statusText,
      badgeText: v.badgeText, valueText: v.valueText, progress: v.progress,
      color: v.color, lines: v.lines, updatedText: v.updatedText,
      current: state.current && state.current.id === v.id
    });
  }
  var sel = state.selection || {};
  return {
    ok: true,
    mode: state.mode,
    chatID: state.chatID,
    model: sel.model || "",
    provider: sel.provider || "",
    account: sel.storeID || "",
    hasCache: !!poolsPath,
    showInComposer: !!showInComposer,
    ringStyle: !!ringStyle,
    scannedAt: state.scannedAt,
    items: items
  };
}

function summaryText() {
  if (!state.items.length) return poolsPath ? "配额缓存里还没有服务商" : "找不到 Luros 的配额缓存（Quota/pools.json）";
  var cur = state.current;
  var head = cur
    ? ("当前：" + cur.label + " · " + (cur.valueText || cur.statusText) + "\n")
    : "没对上当前的服务商\n";
  var lines = [];
  for (var i = 0; i < state.items.length && i < 8; i++) {
    var v = state.items[i];
    lines.push((cur && v.id === cur.id ? "· " : "  ") + (v.label || v.providerName) + "：" + v.valueText + "（" + v.statusText + "）");
  }
  return head + lines.join("\n");
}

function start() {
  refreshPrefs(true).then(function () { scan(); }).catch(function () { scan(); });
}

exports.activate = function (context) {
  ctx = context;

  showInComposer = safe(function () { return ctx.storage.get("showInComposer"); }, null);
  if (showInComposer === null || showInComposer === undefined) showInComposer = true;
  else showInComposer = !!showInComposer;
  ringStyle = safe(function () { return ctx.storage.get("ringStyle"); }, false) === true;

  poolsPath = resolveInData(POOLS_REL);
  sessionsPath = resolveInData(SESSIONS_REL);
  cleanupOldSettings();

  ctx.ui.onMessage(async function (method, payload) {
    if (method === "snapshot") {
      if (!state.scannedAt) await refresh(false);
      return snapshot();
    }
    if (method === "refresh") return await manualRefreshCurrent();
    if (method === "setComposer") {
      showInComposer = !!(payload && payload.value);
      safe(function () { ctx.storage.set("showInComposer", showInComposer); });
      lastComposerKey = null;
      renderComposer();
      return snapshot();
    }
    if (method === "setStyle") {
      ringStyle = !!(payload && payload.value);
      safe(function () { ctx.storage.set("ringStyle", ringStyle); });
      lastComposerKey = null;
      renderComposer();
      return snapshot();
    }
    if (method === "summary") return { ok: true, text: summaryText() };
    return { ok: false, error: "unknown method: " + method };
  });

  safe(function () {
    ctx.ui.commands.register({
      name: "usage",
      description: "查看当前服务商的用量与余额",
      handler: async function () {
        await refresh(true);
        return { title: "服务商用量", message: summaryText() };
      }
    });
  });

  // 发消息前、每轮结束后都立刻对一次：切聊天/换账号与新一轮用量都能马上反映
  safe(function () {
    ctx.hooks.on("BeforePrompt", function () {
      refresh(true).catch(function () {});
      return null;
    });
    ctx.hooks.on("AfterTurn", function () {
      refresh(true).catch(function () {});
      return null;
    });
  });

  start();

  ctx.service.setInterval(function () {
    refresh(false).catch(function () {});
  }, 2500);

  safe(function () {
    ctx.log.info("provider-usage 已加载：缓存 " + (poolsPath || "未找到") + "，偏好 " + (prefsSource() || "未找到") + "，服务商 " + state.items.length + " 个");
  });
};

exports.deactivate = function () {
  safe(function () { ctx.ui.composer.removeItem("provider_usage"); });
};
