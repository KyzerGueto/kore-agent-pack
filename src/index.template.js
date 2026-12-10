/*!
 * Kore Agent Pack - index.js
 * Runtime: Kore plugin host, avaliado por new Function("fetch", "localStorage", "kore", source)
 * Alvo: API HTTP do servidor opencode que o Kore desktop serve (Authorization injetada no frame top-level)
 * Escrita: POST /api/experimental/fs/write (corpo Uint8Array cru) e conferencia por GET /api/fs/list
 * Nenhum endpoint inventado: routes conferidas em packages/protocol/src/groups/{fs,server,location}.ts
 */
(function () {
  "use strict";

  var AGENTS = /*__AGENTS__*/ [];
  var PACK = { id: "kore-agent-pack", name: "Kore Agent Pack", version: "1.1.0" };
  var DAEMON_PORT = "41990";
  var MAX_LOG = 300;

  var state = {
    base: "",
    info: null,
    scope: "global",
    home: "",
    configDir: "",
    projectDir: "",
    agentDir: "",
    manual: false,
    agentDirExisted: false,
    present: {},
    busy: false,
    lines: [],
    root: null,
  };

  var encoder = new TextEncoder();

  // ---------------- utilidades ----------------

  function message(err) {
    if (!err) return "erro desconhecido";
    if (err.name === "AbortError") return "tempo esgotado";
    return err.message || String(err);
  }

  function log(text, kind) {
    state.lines.push({ text: String(text), kind: kind || "info" });
    if (state.lines.length > MAX_LOG) state.lines.splice(0, state.lines.length - MAX_LOG);
    paintLog();
  }

  function enc(value) {
    return encodeURIComponent(String(value));
  }

  function joinPath(dir, name) {
    if (!dir) return name;
    if (isWindowsPath(dir)) return dir.replace(/[\\/]+$/, "") + "\\" + name;
    return dir.replace(/\/+$/, "") + "/" + name;
  }

  function isWindowsPath(value) {
    return /^[a-zA-Z]:[\\/]/.test(value) || String(value).indexOf("\\\\") === 0;
  }

  function parentDir(value) {
    var clean = String(value || "").replace(/[\\/]+$/, "");
    var cut = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    return cut > 0 ? clean.slice(0, cut) : clean;
  }

  function lastSegment(value) {
    var clean = String(value || "").replace(/[\\/]+$/, "");
    var cut = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    return cut >= 0 ? clean.slice(cut + 1) : clean;
  }

  function dirNames(entries) {
    var names = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i] || {};
      if (entry.type === "file") continue;
      var name = lastSegment(entry.path);
      if (name) names.push(name.toLowerCase());
    }
    return names;
  }

  function allNames(entries) {
    var names = [];
    for (var i = 0; i < entries.length; i++) {
      var name = lastSegment((entries[i] || {}).path);
      if (name) names.push(name.toLowerCase());
    }
    return names;
  }

  function samePath(a, b) {
    var left = String(a || "").replace(/[\\/]+$/, "");
    var right = String(b || "").replace(/[\\/]+$/, "");
    return left.toLowerCase() === right.toLowerCase();
  }

  async function readJson(res) {
    var text = "";
    try {
      text = await res.text();
    } catch (err) {
      return null;
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (err) {
      return null;
    }
  }

  // ---------------- HTTP ----------------

  async function request(path, init, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, timeoutMs || 20000);
    var options = {};
    if (init) {
      for (var key in init) {
        if (Object.prototype.hasOwnProperty.call(init, key)) options[key] = init[key];
      }
    }
    options.signal = controller.signal;
    try {
      return await fetch(state.base + path, options);
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeBase(base) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, 2500);
    try {
      var res = await fetch(base + "/api/info", { signal: controller.signal });
      if (!res || !res.ok) return null;
      var info = await readJson(res);
      if (!info || typeof info.version !== "string") return null;
      if (!info.paths || typeof info.paths.tmp !== "string") return null;
      return info;
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------- descoberta do servidor ----------------

  function collectUrls(node, out, depth) {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) collectUrls(node[i], out, depth + 1);
      return;
    }
    var keys = ["url", "n", "baseUrl", "origin"];
    for (var k = 0; k < keys.length; k++) {
      var value = node[keys[k]];
      if (typeof value === "string" && /^https?:\/\//i.test(value)) out.push(value);
    }
    for (var key in node) {
      var child = node[key];
      if (child && typeof child === "object") collectUrls(child, out, depth + 1);
    }
  }

  async function snapshotUrls() {
    var found = [];
    try {
      var electron = typeof window !== "undefined" ? window.electron : null;
      var snapshot = electron ? electron.storageSnapshot : null;
      if (!snapshot || typeof snapshot.then !== "function") return found;
      var data = await snapshot;
      if (!data || typeof data !== "object") return found;
      for (var store in data) {
        var items = data[store] && data[store].items;
        if (!items || typeof items !== "object") continue;
        for (var key in items) {
          var raw = items[key];
          if (typeof raw !== "string") continue;
          if (!/^[\s]*[\[{]/.test(raw)) continue;
          try {
            collectUrls(JSON.parse(raw), found, 0);
          } catch (err) {
            // item nao-JSON, ignora
          }
        }
      }
    } catch (err) {
      // sem snapshot: segue para resource timing e defaults
    }
    return found;
  }

  function resourceUrls() {
    var found = [];
    try {
      var entries = performance.getEntriesByType("resource") || [];
      for (var i = 0; i < entries.length; i++) {
        var name = entries[i] && entries[i].name;
        if (!name) continue;
        try {
          var parsed = new URL(name);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
          if (parsed.pathname.indexOf("/api/") !== 0) continue;
          found.push(parsed.origin);
        } catch (err) {
          // entrada invalida
        }
      }
    } catch (err) {
      // sem resource timing
    }
    return found;
  }

  function acceptCandidate(url, out, seen) {
    if (!url || typeof url !== "string") return;
    var base = url.replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(base)) return;
    try {
      if (new URL(base).port === DAEMON_PORT) return;
    } catch (err) {
      return;
    }
    var key = base.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(base);
  }

  async function candidates() {
    var out = [];
    var seen = Object.create(null);

    var stored = await snapshotUrls();
    for (var i = 0; i < stored.length; i++) acceptCandidate(stored[i], out, seen);

    var resources = resourceUrls();
    for (var j = 0; j < resources.length; j++) acceptCandidate(resources[j], out, seen);

    try {
      if (location.protocol === "http:" || location.protocol === "https:") acceptCandidate(location.origin, out, seen);
    } catch (err) {
      // sem location
    }

    acceptCandidate("http://127.0.0.1:4096", out, seen);
    acceptCandidate("http://localhost:4096", out, seen);
    return out;
  }

  async function detectServer() {
    var list = await candidates();
    if (!list.length) return null;
    log("Sondando " + list.length + " endereco(s): " + list.join(" "), "info");
    var probes = await Promise.all(
      list.map(function (base) {
        return probeBase(base).then(function (info) {
          return info ? { base: base, info: info } : null;
        });
      })
    );
    for (var i = 0; i < probes.length; i++) {
      if (probes[i]) return probes[i];
    }
    return null;
  }

  // ---------------- filesystem remoto ----------------

  async function listDir(path) {
    var res = await request("/api/fs/list?path=" + enc(path), { method: "GET" }, 15000);
    if (res.status === 404) return { ok: false, missing: true, status: 404 };
    if (!res.ok) {
      var body = await readJson(res);
      return { ok: false, status: res.status, error: (body && (body.message || body._tag)) || "HTTP " + res.status };
    }
    var parsed = await readJson(res);
    if (!parsed || !Array.isArray(parsed.data)) {
      return { ok: false, status: res.status, error: "resposta inesperada em /api/fs/list" };
    }
    return { ok: true, entries: parsed.data };
  }

  async function writeText(absPath, text) {
    var bytes = encoder.encode(text);
    var url = "/api/experimental/fs/write?path=" + enc(absPath);
    var res = await request(url, { method: "POST", body: bytes }, 30000);
    if (!res.ok && (res.status === 400 || res.status === 415 || res.status === 422)) {
      // Builds que exigem content-type declarado: repete uma vez com o header binario.
      res = await request(
        url,
        { method: "POST", body: bytes, headers: { "Content-Type": "application/octet-stream" } },
        30000
      );
    }
    if (!res.ok) {
      var body = await readJson(res);
      return { ok: false, status: res.status, error: (body && (body.message || body._tag)) || "HTTP " + res.status };
    }
    var parsed = await readJson(res);
    var resolved = parsed && parsed.data && parsed.data.path;
    return { ok: true, resolved: typeof resolved === "string" ? resolved : "" };
  }

  // ---------------- resolucao de caminhos ----------------

  function deriveHome(tmp) {
    if (!tmp) return "";
    var value = String(tmp).replace(/[\\/]+$/, "");
    var match = value.match(/^(.*?)[\\/]AppData[\\/](?:Local|Roaming|LocalLow)[\\/]Temp[\\/][^\\/]+$/i);
    return match ? match[1] : "";
  }

  function usersRoot(tmp) {
    var match = String(tmp || "").match(/^([a-zA-Z]:)[\\/]/);
    return match ? match[1] + "\\Users" : "";
  }

  async function userHomes() {
    var homes = [];
    var roots = [];
    var winUsers = usersRoot(state.info && state.info.paths && state.info.paths.tmp);
    if (winUsers) roots.push(winUsers);
    roots.push("/home", "/Users");

    for (var i = 0; i < roots.length; i++) {
      var listed = await listDir(roots[i]);
      if (!listed.ok) continue;
      var names = dirNames(listed.entries).slice(0, 12);
      for (var j = 0; j < names.length; j++) {
        var candidate = joinPath(roots[i], names[j]);
        var paths = configCandidatesFor(candidate);
        for (var k = 0; k < paths.length; k++) {
          var probe = await listDir(paths[k]);
          if (probe.ok) {
            homes.push(candidate);
            break;
          }
        }
      }
    }
    return homes;
  }

  function scoreConfig(names) {
    var score = 0;
    if (names.indexOf("opencode.json") >= 0 || names.indexOf("opencode.jsonc") >= 0) score += 4;
    if (names.indexOf("agents.md") >= 0) score += 2;
    if (names.indexOf("agent") >= 0 || names.indexOf("agents") >= 0) score += 2;
    if (names.indexOf("skills") >= 0 || names.indexOf("plugins") >= 0) score += 1;
    return score;
  }

  function configCandidatesFor(home) {
    if (!home) return [];
    if (isWindowsPath(home)) {
      return [
        joinPath(home, ".config\\opencode"),
        joinPath(home, "AppData\\Roaming\\opencode"),
      ];
    }
    return [joinPath(home, ".config/opencode")];
  }

  async function resolveConfigDir(homes) {
    var list = [];
    for (var i = 0; i < homes.length; i++) {
      var items = configCandidatesFor(homes[i]);
      for (var j = 0; j < items.length; j++) list.push({ dir: items[j], home: homes[i] });
    }
    if (!list.length) return null;

    var best = null;
    for (var k = 0; k < list.length; k++) {
      var listed = await listDir(list[k].dir);
      if (!listed.ok) continue;
      var score = scoreConfig(allNames(listed.entries));
      if (!best || score > best.score) best = { dir: list[k].dir, home: list[k].home, score: score };
      if (score >= 6) break;
    }
    if (!best) best = { dir: list[0].dir, home: list[0].home, score: -1 };
    return best;
  }

  async function resolveConfig() {
    var derived = deriveHome(state.info && state.info.paths && state.info.paths.tmp);
    var config = await resolveConfigDir(derived ? [derived] : []);
    // Derivacao barata basta quando achou config real; senao varre os usuarios.
    if (config && config.score >= 0) return config;

    var scanned = await userHomes();
    if (!scanned.length) return config;
    var homes = [];
    for (var i = 0; i < scanned.length; i++) {
      if (!derived || !samePath(derived, scanned[i])) homes.push(scanned[i]);
    }
    var found = await resolveConfigDir(homes);
    if (found && found.score >= 0) return found;
    return config || found;
  }

  function defaultAgentDir() {
    if (state.scope === "project") {
      if (!state.projectDir) return "";
      return joinPath(joinPath(state.projectDir, ".opencode"), "agent");
    }
    if (!state.configDir) return "";
    return joinPath(state.configDir, "agent");
  }

  async function refreshPresence() {
    state.present = {};
    state.agentDirExisted = false;
    if (!state.agentDir) return;
    var listed = await listDir(state.agentDir);
    if (!listed.ok) return;
    state.agentDirExisted = true;
    var names = allNames(listed.entries);
    for (var i = 0; i < AGENTS.length; i++) {
      state.present[AGENTS[i].file] = names.indexOf(AGENTS[i].file.toLowerCase()) >= 0;
    }
  }

  // ---------------- escrita de agents ----------------

  function disabledContent(agent) {
    // `disabled: true` e chave nativa do decoder de agent; remove o agent do editor sem apagar o arquivo.
    return agent.content.replace(/^---\r?\n/, "---\ndisabled: true\n");
  }

  async function installAgent(agent) {
    if (!state.agentDir) {
      log(agent.file + ": pasta de destino nao resolvida", "err");
      return false;
    }
    var target = joinPath(state.agentDir, agent.file);
    var written = await writeText(target, agent.content);
    if (!written.ok) {
      log(agent.file + ": falha na escrita (" + written.error + ")", "err");
      return false;
    }
    if (written.resolved && !samePath(written.resolved, target)) {
      log(agent.file + ": servidor gravou em " + written.resolved + " (destino pedido: " + target + ")", "warn");
      target = written.resolved;
    }
    var listed = await listDir(parentDir(target));
    var present = listed.ok && allNames(listed.entries).indexOf(agent.file.toLowerCase()) >= 0;
    state.present[agent.file] = present;
    if (present) log("instalado " + target, "ok");
    else log(agent.file + ": escrita aceita, mas o arquivo nao aparece na listagem", "warn");
    return present;
  }

  async function disableAgent(agent) {
    if (!state.agentDir) {
      log(agent.file + ": pasta de destino nao resolvida", "err");
      return false;
    }
    var target = joinPath(state.agentDir, agent.file);
    var written = await writeText(target, disabledContent(agent));
    if (!written.ok) {
      log(agent.file + ": falha ao desativar (" + written.error + ")", "err");
      return false;
    }
    log("desativado " + target + " (disabled: true)", "warn");
    return true;
  }

  async function reloadConfig() {
    try {
      var res = await request("/api/location/reload", { method: "POST" }, 60000);
      if (res.ok) log("config recarregada: os agents aparecem no seletor do opencode", "ok");
      else log("reload respondeu HTTP " + res.status + " (os agents serao lidos no proximo reload)", "warn");
    } catch (err) {
      log("reload: " + message(err), "warn");
    }
  }

  // ---------------- boot ----------------

  async function boot() {
    var hit = await detectServer();
    if (!hit) {
      state.base = "";
      state.info = null;
      log("Servidor opencode nao encontrado. Abra uma conversa no Kore e clique em detectar.", "err");
      paint();
      return;
    }
    state.base = hit.base;
    state.info = hit.info;
    log("Servidor " + hit.base + " v" + hit.info.version + " pid " + hit.info.pid, "ok");

    try {
      var locationRes = await request("/api/location", { method: "GET" }, 15000);
      var locationBody = locationRes.ok ? await readJson(locationRes) : null;
      state.projectDir = (locationBody && locationBody.directory) || "";
      if (state.projectDir) log("Projeto " + state.projectDir, "info");
    } catch (err) {
      log("location: " + message(err), "warn");
    }

    var config = await resolveConfig();
    if (config) {
      state.configDir = config.dir;
      if (config.home) state.home = config.home;
      log("Config " + config.dir + (config.score >= 0 ? " (score " + config.score + ")" : " (ainda inexistente)"), "info");
    } else {
      state.configDir = "";
      log("Config do opencode nao localizada: informe a pasta no campo Destino", "warn");
    }

    if (!state.manual) state.agentDir = defaultAgentDir();
    await refreshPresence();
    paint();
  }

  // ---------------- UI ----------------

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function button(label, onClick) {
    var node = el("button", "kap-btn", label);
    node.type = "button";
    node.disabled = state.busy;
    if (onClick) node.addEventListener("click", onClick);
    return node;
  }

  function row(label, valueNode) {
    var node = el("div", "kap-row");
    node.appendChild(el("span", "kap-label", label));
    node.appendChild(valueNode);
    return node;
  }

  function paintLog() {
    var root = state.root;
    if (!root) return;
    var box = root.querySelector(".kap-log");
    if (!box) return;
    box.textContent = "";
    if (!state.lines.length) {
      box.appendChild(el("div", "kap-line kap-muted", "sem eventos"));
      return;
    }
    for (var i = 0; i < state.lines.length; i++) {
      var line = state.lines[i];
      box.appendChild(el("div", "kap-line kap-" + line.kind, line.text));
    }
    box.scrollTop = box.scrollHeight;
  }

  function agentCard(agent) {
    var item = el("div", "kap-agent");
    var top = el("div", "kap-agent-top");
    top.appendChild(el("span", "kap-agent-name", agent.title));
    var present = Boolean(state.present[agent.file]);
    var status = el("span", "kap-status", present ? "presente" : "ausente");
    status.setAttribute("data-state", present ? "ok" : "off");
    top.appendChild(status);
    item.appendChild(top);
    item.appendChild(el("div", "kap-agent-desc", agent.summary));

    var buttons = el("div", "kap-agent-actions");
    buttons.appendChild(
      button(present ? "reescrever" : "instalar", function () {
        run("instalar " + agent.file, async function () {
          var fresh = !state.agentDirExisted;
          var ok = await installAgent(agent);
          await refreshPresence();
          if (ok) kore.toast(PACK.name + ": " + agent.title + " instalado.", 3500);
          if (ok && fresh) await reloadConfig();
        });
      })
    );
    buttons.appendChild(
      button("desativar", function () {
        run("desativar " + agent.file, async function () {
          await disableAgent(agent);
          await refreshPresence();
        });
      })
    );
    item.appendChild(buttons);
    return item;
  }

  function paint() {
    var root = state.root;
    if (!root) return;
    root.textContent = "";

    var card = el("div", "kap-card");

    var head = el("div", "kap-head");
    head.appendChild(el("div", "kap-title", PACK.name + " v" + PACK.version));
    var badge = el("span", "kap-badge", state.base ? "conectado" : "offline");
    badge.setAttribute("data-state", state.base ? "ok" : "off");
    head.appendChild(badge);
    card.appendChild(head);

    var serverValue = el("div", "kap-inline");
    serverValue.appendChild(el("code", "kap-code", state.base || "nao detectado"));
    serverValue.appendChild(button("detectar", onDetect));
    card.appendChild(row("Servidor", serverValue));

    var seg = el("div", "kap-seg");
    var scopes = [
      ["global", "Global"],
      ["project", "Projeto"],
    ];
    for (var s = 0; s < scopes.length; s++) {
      (function (item) {
        var choice = el("button", "kap-seg-btn", item[1]);
        choice.type = "button";
        choice.disabled = state.busy || (item[0] === "project" && !state.projectDir);
        choice.setAttribute("data-active", String(state.scope === item[0]));
        choice.addEventListener("click", function () {
          state.scope = item[0];
          state.manual = false;
          state.agentDir = defaultAgentDir();
          refreshPresence()
            .catch(function () {})
            .then(paint);
        });
        seg.appendChild(choice);
      })(scopes[s]);
    }
    card.appendChild(row("Escopo", seg));

    var input = el("input", "kap-input");
    input.type = "text";
    input.spellcheck = false;
    input.value = state.agentDir;
    input.placeholder = "C:\\Users\\voce\\.config\\opencode\\agent";
    input.addEventListener("input", function () {
      state.manual = true;
      state.agentDir = input.value.trim();
    });
    input.addEventListener("change", function () {
      state.manual = true;
      state.agentDir = input.value.trim();
      refreshPresence()
        .catch(function () {})
        .then(paint);
    });
    var dirRow = row("Destino", input);
    dirRow.className += " kap-row-dir";
    card.appendChild(dirRow);

    var facts = el("div", "kap-facts");
    facts.appendChild(el("span", "kap-fact", "home: " + (state.home || "?")));
    facts.appendChild(el("span", "kap-fact", "config: " + (state.configDir || "?")));
    card.appendChild(facts);

    var actions = el("div", "kap-actions");
    actions.appendChild(button("instalar todos", onInstallAll));
    actions.appendChild(button("atualizar estado", onRefresh));
    actions.appendChild(button("recarregar config", onReload));
    card.appendChild(actions);

    var list = el("div", "kap-list");
    for (var i = 0; i < AGENTS.length; i++) list.appendChild(agentCard(AGENTS[i]));
    card.appendChild(list);

    card.appendChild(el("div", "kap-log"));
    card.appendChild(
      el(
        "div",
        "kap-foot",
        "Grava markdown em <destino> e usa disabled: true para desligar. Nada e escrito sem clique."
      )
    );

    root.appendChild(card);
    paintLog();
  }

  // ---------------- acoes ----------------

  async function run(label, task) {
    if (state.busy) return;
    state.busy = true;
    paint();
    try {
      await task();
    } catch (err) {
      log(label + ": " + message(err), "err");
    } finally {
      state.busy = false;
      paint();
    }
  }

  function onDetect() {
    run("detectar", boot);
  }

  function onRefresh() {
    run("atualizar estado", async function () {
      if (!state.base) {
        log("sem servidor: clique em detectar primeiro", "err");
        return;
      }
      await refreshPresence();
      log("estado atualizado: " + state.agentDir, "info");
    });
  }

  function onReload() {
    run("recarregar", async function () {
      if (!state.base) {
        log("sem servidor: clique em detectar primeiro", "err");
        return;
      }
      await reloadConfig();
    });
  }

  function onInstallAll() {
    run("instalar todos", async function () {
      if (!state.base) {
        log("sem servidor: clique em detectar primeiro", "err");
        return;
      }
      if (!state.agentDir) {
        log("Destino vazio: informe a pasta do agent ou detecte o servidor.", "err");
        return;
      }
      var fresh = !state.agentDirExisted;
      var ok = 0;
      for (var i = 0; i < AGENTS.length; i++) {
        if (await installAgent(AGENTS[i])) ok++;
      }
      log("Concluido: " + ok + "/" + AGENTS.length + " arquivo(s) em " + state.agentDir, ok === AGENTS.length ? "ok" : "warn");
      if (ok) kore.toast(PACK.name + ": " + ok + " agent(s) instalado(s).", 4000);
      await refreshPresence();
      if (ok && fresh) await reloadConfig();
    });
  }

  // ---------------- registro ----------------

  kore.registerPanel({
    id: "kore-agent-pack",
    title: "Agent Pack",
    subtitle: "personas Combo2X no opencode",
    badge: String(AGENTS.length),
    render: function (container) {
      var root = el("div", "kap");
      container.appendChild(root);
      state.root = root;
      if (!state.manual && !state.agentDir) state.agentDir = defaultAgentDir();
      paint();
      boot()
        .catch(function (err) {
          log("boot: " + message(err), "err");
          paint();
        })
        .then(paint);
      return function () {
        state.root = null;
        container.textContent = "";
      };
    },
  });
})();