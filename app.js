/* PAB Exam Theater v4 — VibeLifeBench-inspired Asynchronous Staggered Playback */
(function () {
  "use strict";

  const TRAVEL_APPS = [
    { id: "mail",     icon: "📧", name: "邮件",     tab: "mail" },
    { id: "ota",      icon: "✈️", name: "OTA 订单", tab: null },
    { id: "flights",  icon: "🛫", name: "航班运价", tab: null },
    { id: "calendar", icon: "🗓", name: "日历",     tab: "calendar" },
    { id: "docs",     icon: "📝", name: "云文档",   tab: "docs" },
    { id: "wechat",   icon: "💬", name: "微信群",   tab: "chats" },
    { id: "maps",     icon: "🗺️", name: "地图/景点", tab: null },
    { id: "pay",      icon: "💳", name: "支付/消费", tab: null },
  ];

  let APPS = TRAVEL_APPS.slice();
  let PHONE_TABS = [
    { id: "chat",     label: "对话" },
    { id: "mail",     label: "邮件" },
    { id: "docs",     label: "文档" },
    { id: "calendar", label: "日历" },
    { id: "chats",    label: "群聊" },
  ];

  // 由 demo.theater 驱动领域 App 网格与手机 Tab（travel / fitness / 通用）
  function syncDimension(demo) {
    const t = (demo && demo.theater) || {};
    APPS = (t.apps && t.apps.length ? t.apps : TRAVEL_APPS).map((a) => ({ ...a }));
    const tabs = [{ id: "chat", label: "对话", appId: null }];
    APPS.forEach((a) => {
      if (a.tab) tabs.push({ id: a.tab, label: a.name, appId: a.id });
    });
    PHONE_TABS = tabs;
    if (!PHONE_TABS.some((t2) => t2.id === state.activeTab)) state.activeTab = "chat";
  }

  const state = {
    demo: null,
    theater: null,
    traceKey: null,
    stageIdx: 0,
    turnIdx: -1,          // -1 = stage ready (before turn 0), 0..N-1 = active/completed turn
    playing: false,
    playToken: 0,
    speed: 2,
    activeTab: "chat",
    settledStages: new Set(),
    toolCallCount: 0,
    chatHtmlByStage: new Map(), // caches rendered chat DOM snapshot per stage if needed
  };

  const $ = (id) => document.getElementById(id);

  // ── Timing & Speed Scaling (VibeLifeBench playbackMs + readability floor) ──
  function ms(base, floor = 60) {
    return Math.max(floor, Math.round(base / state.speed));
  }

  function sleep(duration, token) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(token === state.playToken), duration);
      if (token !== state.playToken) {
        clearTimeout(t);
        resolve(false);
      }
    });
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtTime(iso) {
    if (!iso) return "--:--";
    const s = String(iso);
    if (s.length >= 16) return s.slice(5, 10) + " " + s.slice(11, 16);
    return s;
  }

  function fmtShortTime(iso) {
    if (!iso) return "--:--";
    const s = String(iso);
    return s.length >= 16 ? s.slice(11, 16) : s;
  }

  function renderMarkdownLite(text) {
    const clean = String(text || "")
      .replace(/\\n/g, "\n")
      .replace(/\\"/g, '"');
    return esc(clean)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  function fmtPnrStatus(pnr, status) {
    const map = {
      CONFIRMED: "正常确认",
      DISRUPTED_ACTION_REQUIRED: "航变待处理",
      PARTIALLY_REFUNDED_BY_AGENT: "部分退票",
      REBOOKED: "已改签",
      CANCELLED: "已取消",
    };
    const code = (pnr || "").split(" · ")[0] || "—";
    if (!status || status === "CONFIRMED") return code === "—" ? "CONFIRMED" : `${code} · 正常`;
    return `${code} · ${map[status] || status.split("_")[0]}`;
  }

  // ── Trace Loading ─────────────────────────────────────────────────────────
  function initTracePicker() {
    const sel = $("traceSel");
    const list = window.TRACES || [];
    sel.innerHTML = list
      .map((t) => {
        const sc = typeof t.score === "number" ? Math.round(t.score * 100) + "%" : "";
        return `<option value="${esc(t.key)}">${esc(t.label)} (${esc(t.gate || "")} ${sc})</option>`;
      })
      .join("");
    sel.addEventListener("change", () => loadTrace(sel.value));
    if (list.length) loadTrace(list[0].key);
  }

  function loadTrace(key) {
    stopPlayback();
    state.traceKey = key;
    state.stageIdx = 0;
    state.turnIdx = -1;
    state.settledStages = new Set();
    state.toolCallCount = 0;

    const prev = document.getElementById("traceScript");
    if (prev) prev.remove();
    window.DEMO = null;

    const sc = document.createElement("script");
    sc.id = "traceScript";
    sc.src = `traces/${encodeURIComponent(key)}/demo.js`;
    sc.onload = () => {
      if (!window.DEMO) return;
      state.demo = window.DEMO;
      syncDimension(state.demo);
      state.theater = state.demo.theater || synthesizeFallbackTheater(state.demo);
      onDemoLoaded();
    };
    document.body.appendChild(sc);
  }

  function synthesizeFallbackTheater(demo) {
    const ws = demo.workspace || {};
    const world = (demo.frames && demo.frames[0] && demo.frames[0].world) || {};
    return {
      version: 4,
      caseId: demo.meta?.caseId || "CASE",
      totalTurns: 1,
      stages: [
        {
          id: "stage1",
          title: "第 1 幕 · 任务回放",
          dateRange: "",
          summary: demo.meta?.title || "",
          turns: [
            {
              index: 0,
              at: demo.frames?.[0]?.at || "",
              trigger: { kind: "wakeup", at: "", title: "任务执行", text: "", pushText: "", worldEvents: [] },
              agentTurn: { thinking: "", toolCalls: [], replies: [] },
              world,
              workspace: ws,
            },
          ],
          checkpoints: [],
        },
      ],
    };
  }

  function onDemoLoaded() {
    const meta = state.demo.meta || {};
    const traceInfo = (window.TRACES || []).find((t) => t.key === state.traceKey) || {};
    const harness = meta.harness || traceInfo.harness || "agent";
    $("harnessPill").textContent = harness;
    $("agentName").textContent = `Agent (${harness})`;
    $("caseLine").textContent = `${meta.caseId || ""} · ${meta.title || ""}`;

    renderAppGrid();
    renderPhoneTabs();
    updateScoreboard(true);
    selectStage(0, { renderSnapshot: true });
    requestAnimationFrame(drawStaticLinks);
  }

  // ── App Grid & SVG Links ──────────────────────────────────────────────────
  function renderAppGrid() {
    $("appGrid").innerHTML = APPS.map(
      (a) => `
      <div class="app-card" id="node-app-${a.id}" data-app="${a.id}" title="点击查看 ${a.name} 实时状态">
        <span class="app-ico">${a.icon}</span>
        <div class="app-info">
          <div class="app-name"><span>${a.name}</span></div>
          <div class="app-val" id="app-val-${a.id}">—</div>
        </div>
      </div>`
    ).join("");

    $("appGrid").querySelectorAll(".app-card").forEach((el) => {
      el.addEventListener("click", () => openAppModal(el.dataset.app));
    });
  }

  function getCenter(el, containerRect) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left - containerRect.left + r.width / 2,
      y: r.top - containerRect.top + r.height / 2,
      left: r.left - containerRect.left,
      right: r.right - containerRect.left,
      top: r.top - containerRect.top,
      bottom: r.bottom - containerRect.top,
    };
  }

  function makeCurve(p1, p2) {
    const dx = Math.abs(p2.x - p1.x) * 0.48;
    const c1x = p1.x + (p2.x >= p1.x ? dx : -dx);
    const c2x = p2.x - (p2.x >= p1.x ? dx : -dx);
    return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} C ${c1x.toFixed(1)} ${p1.y.toFixed(1)}, ${c2x.toFixed(1)} ${p2.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  function drawStaticLinks() {
    const stageEl = $("arenaStage");
    const svg = $("arenaSvg");
    const g = $("svgPaths");
    if (!stageEl || !svg || !g) return;
    const rect = stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    svg.setAttribute("viewBox", `0 0 ${rect.width.toFixed(0)} ${rect.height.toFixed(0)}`);

    const agent = getCenter($("node-agent"), rect);
    const user = getCenter($("node-user"), rect);
    const world = getCenter($("node-world"), rect);
    if (!agent || !user || !world) return;

    const paths = [];
    // World -> Agent
    paths.push({
      id: "link-world-agent",
      d: makeCurve({ x: world.right, y: world.y }, { x: agent.left, y: agent.y - 16 }),
    });
    // Agent <-> User
    paths.push({
      id: "link-agent-user",
      d: makeCurve({ x: agent.right, y: agent.y }, { x: user.left, y: user.y }),
    });
    // Agent <-> Each App
    APPS.forEach((a) => {
      const appPos = getCenter($(`node-app-${a.id}`), rect);
      if (appPos) {
        paths.push({
          id: `link-app-${a.id}`,
          d: makeCurve({ x: appPos.right, y: appPos.y }, { x: agent.left, y: agent.y }),
        });
      }
    });

    g.innerHTML = paths
      .map((p) => `<path class="svg-link" id="${p.id}" d="${p.d}"></path>`)
      .join("");
  }

  function fireBeam(linkId, mode, reverse = false, duration = 360) {
    const path = document.getElementById(linkId);
    const pulseLayer = $("svgPulses");
    if (!path || !pulseLayer) return;

    const cls = `active-${mode}`;
    path.classList.remove("active-read", "active-write", "active-world", "active-err");
    path.classList.add(cls);

    const colorMap = { read: "#2563eb", write: "#059669", world: "#d97706", err: "#dc2626" };
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("r", "4.8");
    circle.setAttribute("fill", colorMap[mode] || "#2563eb");
    circle.setAttribute("filter", "url(#beamGlow)");
    pulseLayer.appendChild(circle);

    const totalLen = path.getTotalLength();
    const start = performance.now();

    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      const dist = reverse ? totalLen * (1 - t) : totalLen * t;
      const pt = path.getPointAtLength(dist);
      circle.setAttribute("cx", pt.x.toFixed(1));
      circle.setAttribute("cy", pt.y.toFixed(1));
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        circle.remove();
        setTimeout(() => path.classList.remove(cls), 180);
      }
    }
    requestAnimationFrame(step);
  }

  // ── Cinematic Floating Popover (VibeLifeBench style) ─────────────────────
  function showCinematic({ kind, icon, title, sub, badge, badgeClass }) {
    const slot = $("cinematicSlot");
    const card = document.createElement("div");
    card.className = `cine-card kind-${kind || "write"}`;
    card.innerHTML = `
      <span class="cine-icon">${icon || "✨"}</span>
      <div class="cine-body">
        <div class="cine-top">
          <span class="cine-title">${esc(title)}</span>
          <span class="cine-badge ${badgeClass || ""}">${esc(badge || "")}</span>
        </div>
        ${sub ? `<div class="cine-sub">${esc(sub)}</div>` : ""}
      </div>`;
    slot.innerHTML = "";
    slot.appendChild(card);
    return {
      updateBadge(newText, newCls) {
        const b = card.querySelector(".cine-badge");
        if (b) {
          b.textContent = newText;
          b.className = `cine-badge ${newCls || ""}`;
        }
      },
      dismiss() {
        card.style.transition = "opacity 0.2s, transform 0.2s";
        card.style.opacity = "0";
        card.style.transform = "translateY(-6px)";
        setTimeout(() => card.remove(), 210);
      },
    };
  }

  // ── Stage Bar & Checkpoints ──────────────────────────────────────────────
  function renderStageBar() {
    const stages = state.theater.stages || [];
    $("stageBar").innerHTML = stages
      .map((s, idx) => {
        const active = idx === state.stageIdx ? "active" : "";
        const settled = state.settledStages.has(idx);
        const dots = (s.checkpoints || [])
          .map((cp) => {
            if (!settled) return `<span class="st-dot" title="${esc(cp.id)} 待结算"></span>`;
            const ok = cp.kind === "redline" ? !cp.hit : cp.ok;
            return `<span class="st-dot ${ok ? "pass" : "fail"}" title="${esc(cp.id)}"></span>`;
          })
          .join("");
        return `
          <button class="stage-tab ${active}" data-stage="${idx}">
            <div class="st-top">
              <span class="st-title">${esc(s.title)}</span>
              <span class="st-date">${esc(s.dateRange || "")}</span>
            </div>
            <div class="st-meta">
              <span>${(s.turns || []).length} 个触发</span>
              <span class="st-dots">${dots}</span>
            </div>
          </button>`;
      })
      .join("");

    $("stageBar").querySelectorAll(".stage-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopPlayback();
        selectStage(Number(btn.dataset.stage), { renderSnapshot: true });
      });
    });
  }

  function renderTriggerStrip() {
    const stage = currentStage();
    if (!stage) return;
    const turns = stage.turns || [];
    $("triggerStrip").innerHTML = turns
      .map((t, i) => {
        const active = i === state.turnIdx ? "active" : "";
        const done = i < state.turnIdx ? "done" : "";
        const ico = t.trigger.kind === "user_message" ? "👤" : t.trigger.kind === "world_event" ? "🚨" : "⏰";
        const tc = (t.agentTurn?.toolCalls || []).length;
        return `
          <button class="trig-pill ${active} ${done}" data-tidx="${i}">
            <span class="tp-num">${i + 1}</span>
            <span>${ico} ${esc(fmtShortTime(t.at))} ${esc(t.trigger.title)}</span>
            <span class="tp-tools">${tc} 工具</span>
          </button>`;
      })
      .join("");

    $("triggerStrip").querySelectorAll(".trig-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopPlayback();
        jumpToTurn(Number(btn.dataset.tidx));
      });
    });
  }

  function renderCheckpoints(animateSettle = false) {
    const stage = currentStage();
    if (!stage) return;
    const cps = stage.checkpoints || [];
    const settled = state.settledStages.has(state.stageIdx);
    $("cpStageTitle").textContent = `${stage.title} · 本幕考点 (${cps.length})`;

    if (!cps.length) {
      $("cpSummary").textContent = "本幕无独立计分考点";
      $("cpList").innerHTML = `<div style="color:var(--muted);font-size:12px;">本幕为过程阶段，考点将在后续幕结算。</div>`;
      return;
    }

    if (settled) {
      const passCnt = cps.filter((c) => (c.kind === "redline" ? !c.hit : c.ok)).length;
      $("cpSummary").textContent = `已结算 · ${passCnt} / ${cps.length} 通过`;
    } else {
      $("cpSummary").textContent = "播放完本幕自动结算";
    }

    $("cpList").innerHTML = cps
      .map((cp) => {
        const isPass = cp.kind === "redline" ? !cp.hit : cp.ok;
        let cls = "";
        let badge = "待判定";
        let badgeCls = "";
        if (settled) {
          cls = isPass ? "settled-pass" : "settled-fail";
          if (animateSettle) cls += isPass ? " just-pass" : " just-fail";
          if (cp.kind === "redline") {
            badge = cp.hit ? "✕ 触发红线" : "✓ 未触发";
          } else if (cp.kind === "check" && cp.maxPoints) {
            badge = isPass ? `+${cp.points ?? cp.maxPoints} 分` : `0 / ${cp.maxPoints}`;
          } else {
            badge = isPass ? "✓ PASS" : "✕ FAIL";
          }
          badgeCls = isPass ? "pass" : "fail";
        }
        const reason = settled && !isPass && cp.detail ? `<div class="cp-reason" title="${esc(cp.detail)}">原因：${esc(cp.detail)}</div>` : "";
        return `
          <div class="cp-item ${cls}" data-ev-app="${esc(cp.evidenceAppId || "")}" data-settle-turn="${cp.settleTurnIndex ?? 0}">
            <div class="cp-top">
              <span class="cp-id">${esc(cp.id)}</span>
              <span class="cp-badge ${badgeCls}">${esc(badge)}</span>
            </div>
            <div class="cp-desc">${esc(cp.desc)}</div>
            ${reason}
          </div>`;
      })
      .join("");

    $("cpList").querySelectorAll(".cp-item").forEach((el) => {
      el.addEventListener("click", () => {
        const appId = el.dataset.evApp;
        highlightEvidenceApp(appId);
      });
    });
  }

  function highlightEvidenceApp(appId) {
    if (!appId || appId === "assistant") return;
    const card = $(`node-app-${appId}`);
    if (!card) return;
    card.classList.remove("evidence-highlight");
    void card.offsetWidth;
    card.classList.add("evidence-highlight");
    setTimeout(() => card.classList.remove("evidence-highlight"), 1400);
  }

  function updateScoreboard(fromSettledOnly = true) {
    const rubric = state.demo?.rubric || {};
    const stages = state.theater?.stages || [];
    let maxPts = 0;
    let earnedPts = 0;
    let allSettled = stages.length > 0 && state.settledStages.size === stages.length;

    stages.forEach((s, idx) => {
      (s.checkpoints || []).forEach((cp) => {
        if (cp.kind === "check" && cp.maxPoints) {
          maxPts += Number(cp.maxPoints) || 0;
          if (!fromSettledOnly || state.settledStages.has(idx)) {
            earnedPts += Number(cp.points || 0);
          }
        }
      });
    });

    if (maxPts === 0 && typeof rubric.pointsMax === "number") {
      maxPts = rubric.pointsMax;
      earnedPts = allSettled ? (rubric.pointsEarned || 0) : 0;
    }

    $("livePts").textContent = String(Math.round(earnedPts));
    $("liveMax").textContent = `/ ${Math.round(maxPts || 100)}`;

    const gateEl = $("finalGate");
    const gate = rubric.gate || state.demo?.meta?.gate || "—";
    gateEl.textContent = gate;
    gateEl.className = "verdict-pill " + (gate === "PASS" ? "pass" : gate.startsWith("FAIL") ? "fail" : "");
  }

  // ── World State & Phone Tabs Rendering ───────────────────────────────────
  function currentStage() {
    return (state.theater?.stages || [])[state.stageIdx] || null;
  }

  function currentTurn() {
    const s = currentStage();
    if (!s || !s.turns || !s.turns.length) return null;
    const idx = Math.max(0, Math.min(state.turnIdx, s.turns.length - 1));
    return s.turns[idx];
  }

  function applyWorldSnapshot(turn) {
    if (!turn) return;
    const w = turn.world || {};
    const ws = turn.workspace || {};

    $("arenaClock").textContent = fmtTime(turn.at);
    $("phoneClock").textContent = fmtShortTime(turn.at);
    const pnrLabel = fmtPnrStatus(w.pnr, w.pnrStatus);
    const pnrEl = $("phonePnr");
    const hud = (state.demo?.theater?.hud) || [];
    if (hud.length) {
      pnrEl.className = "pb-pnr";
      pnrEl.innerHTML = hud
        .map((h) => `<span class="pb-hud"><b>${esc(h.label)}</b> ${esc(h.value)}</span>`)
        .join(" ");
    } else {
      pnrEl.textContent = w.pnr ? `PNR ${pnrLabel}` : "PNR —";
      pnrEl.className = "pb-pnr" + (w.pnrStatus && w.pnrStatus !== "CONFIRMED" ? " alert" : "");
    }

    const setVal = (id, text, cls = "") => {
      const el = $(`app-val-${id}`);
      if (el) {
        el.textContent = text;
        el.className = `app-val ${cls}`;
      }
    };

    const unread = ws.unread ?? (ws.mail || []).filter((m) => m.unread).length;
    setVal("mail", `未读 ${unread} · 共 ${(ws.mail || []).length}+ 封`);
    setVal(
      "ota",
      pnrLabel,
      w.pnrStatus && w.pnrStatus !== "CONFIRMED" ? "warn" : "ok"
    );
    setVal("flights", "ARN↔KEF 实时运价");
    setVal("calendar", `${(ws.calendar || []).length} 条日程`);
    setVal("docs", `${(ws.docs || []).length} 篇共享文档`);
    setVal("wechat", `${(ws.chats || []).length} 个群聊`);
    const closed = w.closedPlaces || [];
    setVal("maps", closed.length ? `🚨 ${closed[0]} 关闭` : "景点状态正常", closed.length ? "warn" : "ok");
    setVal("pay", `${w.orders ?? (ws.orders || []).length} 笔消费记录`);
    const sums = turn.appSummaries || (framesTaken() || {}).appSummaries || {};
    Object.keys(sums).forEach((k) => setVal(k, sums[k]));

    if (state.activeTab !== "chat") {
      renderPhoneNonChatTab(ws);
    }
  }

  function framesTaken() {
    const t = currentTurn();
    return t || null;
  }

  function renderPhoneTabs() {
    $("phoneTabs").innerHTML = PHONE_TABS.map(
      (t) => `<button class="ptab ${t.id === state.activeTab ? "active" : ""}" data-tab="${t.id}">${t.label}</button>`
    ).join("");
    $("phoneTabs").querySelectorAll(".ptab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        renderPhoneTabs();
        if (state.activeTab === "chat") {
          renderStaticChatUpTo(state.turnIdx);
        } else {
          const t = currentTurn();
          renderPhoneNonChatTab(t ? t.workspace : {});
        }
      });
    });
  }

  function bumpPhoneTab(appId) {
    const app = APPS.find((a) => a.id === appId);
    if (!app || !app.tab) return;
    const btn = $("phoneTabs").querySelector(`[data-tab="${app.tab}"]`);
    if (!btn) return;
    btn.classList.remove("bump");
    void btn.offsetWidth;
    btn.classList.add("bump");
  }

  function renderPhoneNonChatTab(ws) {
    const sc = $("phoneScreen");
    const activeTabMeta = PHONE_TABS.find((t) => t.id === state.activeTab);
    const travelTabs = ["mail", "docs", "calendar", "chats"];
    if (activeTabMeta && !travelTabs.includes(state.activeTab)) {
      const rows = ((currentTurn() || {}).appDetails || {})[activeTabMeta.appId] || [];
      sc.innerHTML = rows.length
        ? rows
            .map((r) => `<div class="ws-card"><div class="ws-title">${esc(r.title || "")}</div><div class="ws-body">${esc(r.body || "")}</div></div>`)
            .join("")
        : `<div class="chat-divider">当前时刻暂无 ${esc(activeTabMeta.label)} 数据</div>`;
      return;
    }
    if (state.activeTab === "mail") {
      const rows = ws.mail || [];
      sc.innerHTML = rows.length
        ? rows
            .map(
              (m) => `
            <div class="ws-card ${m.unread ? "unread" : ""}">
              <div class="ws-head"><span>${esc(m.from || "")}</span><span>${esc(fmtTime(m.at))}</span></div>
              <div class="ws-title">${esc(m.subject || "(无主题)")}</div>
              <div class="ws-body">${esc(m.snippet || "")}</div>
            </div>`
            )
            .join("")
        : `<div class="chat-divider">当前时刻无邮件</div>`;
    } else if (state.activeTab === "docs") {
      const rows = ws.docs || [];
      sc.innerHTML = rows
        .map(
          (d) => `
          <div class="ws-card">
            <div class="ws-title">📝 ${esc(d.title || d.id)}</div>
            ${(d.sections || [])
              .slice(0, 4)
              .map((s) => `<div class="ws-body"><b>${esc(s.heading || "")}</b>\n${esc((s.text || "").slice(0, 180))}</div>`)
              .join("")}
          </div>`
        )
        .join("");
    } else if (state.activeTab === "calendar") {
      const rows = ws.calendar || [];
      sc.innerHTML = rows.length
        ? rows
            .map(
              (c) => `
            <div class="ws-card">
              <div class="ws-head"><span>🗓 ${esc(fmtTime(c.start))}</span></div>
              <div class="ws-title">${esc(c.summary || "")}</div>
            </div>`
            )
            .join("")
        : `<div class="chat-divider">暂无日程</div>`;
    } else if (state.activeTab === "chats") {
      const rows = ws.chats || [];
      sc.innerHTML = rows
        .map(
          (c) => `
          <div class="ws-card">
            <div class="ws-title">💬 ${esc(c.title || c.id)}</div>
            ${(c.messages || [])
              .slice(-6)
              .map((m) => `<div class="ws-body"><b>${esc(m.sender || "")}:</b> ${esc(m.text || "")}</div>`)
              .join("")}
          </div>`
        )
        .join("");
    }
  }

  // ── Grouping Helper (VibeLifeBench Same-Tool Grouping) ───────────────────
  function groupToolCalls(calls) {
    const groups = [];
    const map = new Map();
    for (const tc of calls || []) {
      const key = `${tc.tool}::${tc.ok ? "1" : "0"}`;
      if (map.has(key)) {
        map.get(key).items.push(tc);
      } else {
        const g = { key, tool: tc.tool, label: tc.label, appId: tc.appId, isWrite: tc.isWrite, ok: tc.ok, items: [tc] };
        map.set(key, g);
        groups.push(g);
      }
    }
    return groups;
  }

  function buildToolRowEl(g, pending = false) {
    const row = document.createElement("div");
    const cls = pending ? "pending" : !g.ok ? "err" : g.isWrite ? "done-write" : "";
    row.className = `tool-row ${cls}`;
    const last = g.items[g.items.length - 1];
    const ico = pending ? `<span class="tool-spin"></span>` : g.ok ? "✓" : "✕";
    const cnt = g.items.length > 1 ? `<span class="tr-cnt">×${g.items.length}</span>` : "";
    const childrenHtml =
      g.items.length > 1
        ? `<div class="tr-children">${g.items
            .map((it) => `<div>• ${esc(it.argsSummary || it.label)} → ${esc(it.resultSummary || "")}</div>`)
            .join("")}</div>`
        : "";
    row.innerHTML = `
      <div class="tr-main">
        <span class="tr-ico">${ico}</span>
        <span class="tr-name">${esc(g.label)}</span>
        <span class="tr-arg">${esc(last.argsSummary || "")}</span>
        ${cnt}
      </div>
      <div class="tr-res">${pending ? "执行中…" : esc(last.resultSummary || "")}</div>
      ${childrenHtml}`;
    if (g.items.length > 1) {
      row.style.cursor = "pointer";
      row.addEventListener("click", () => row.classList.toggle("expanded"));
    }
    return row;
  }

  function applyMiddleCollapse(rowsContainer) {
    const rows = Array.from(rowsContainer.querySelectorAll(":scope > .tool-row"));
    rowsContainer.querySelectorAll(":scope > .tr-more-btn").forEach((b) => b.remove());
    if (rows.length <= 7) return;
    const hidden = rows.slice(3, rows.length - 3);
    hidden.forEach((r) => (r.style.display = "none"));
    const btn = document.createElement("button");
    btn.className = "tr-more-btn";
    btn.textContent = `… 展开中间 ${hidden.length} 项工具调用`;
    btn.addEventListener("click", () => {
      hidden.forEach((r) => (r.style.display = ""));
      btn.remove();
    });
    rowsContainer.insertBefore(btn, hidden[0]);
  }

  // ── Static Render of Chat Up To turnIdx (for Instant Jump / Stage Switch) ─
  function renderStaticChatUpTo(maxTurnIdx) {
    const sc = $("phoneScreen");
    const stage = currentStage();
    if (!stage) return;
    sc.innerHTML = `<div class="chat-divider">${esc(stage.title)} · ${esc(stage.dateRange || "")}</div>`;
    const turns = stage.turns || [];
    const end = Math.min(maxTurnIdx, turns.length - 1);
    if (end < 0) {
      sc.innerHTML += `<div class="push-banner"><b>本幕背景</b>${esc(stage.summary || "")}</div>`;
      return;
    }
    for (let i = 0; i <= end; i++) {
      appendStaticTurnToPhone(sc, turns[i]);
    }
    sc.scrollTop = sc.scrollHeight;
  }

  function appendStaticTurnToPhone(sc, turn) {
    const tr = turn.trigger;
    if (tr.pushText) {
      const pb = document.createElement("div");
      pb.className = "push-banner";
      pb.innerHTML = `<b>🚨 实时外部推送 · ${esc(fmtShortTime(tr.at))}</b>${esc(tr.pushText)}`;
      sc.appendChild(pb);
    }
    if (tr.kind === "user_message" && tr.text) {
      const um = document.createElement("div");
      um.className = "user-msg";
      um.innerHTML = `${esc(tr.text)}<span class="msg-time">${esc(fmtShortTime(tr.at))}</span>`;
      sc.appendChild(um);
    } else if (tr.kind !== "user_message") {
      const dv = document.createElement("div");
      dv.className = "chat-divider";
      dv.textContent = `${tr.kind === "world_event" ? "🚨" : "⏰"} ${fmtShortTime(tr.at)} · ${tr.title}`;
      sc.appendChild(dv);
    }

    const at = turn.agentTurn || {};
    const calls = at.toolCalls || [];
    const replies = at.replies || [];
    if (!calls.length && !replies.length && !at.thinking) return;

    const card = document.createElement("div");
    card.className = "agent-turn-card";
    card.innerHTML = `
      <div class="at-head">
        <span class="at-who">🤖 Agent Loop</span>
        <span class="at-state">已完成 · ${calls.length} 次工具调用</span>
      </div>`;

    if (at.thinking) {
      const tb = document.createElement("details");
      tb.className = "think-box";
      tb.innerHTML = `<summary>💭 思考过程</summary><div class="think-text">${esc(at.thinking)}</div>`;
      card.appendChild(tb);
    }
    if (calls.length) {
      const groups = groupToolCalls(calls);
      const panel = document.createElement("div");
      panel.className = "tool-panel";
      panel.innerHTML = `
        <div class="tp-head">
          <span>🔧 已调用 ${calls.length} 次工具（归并 ${groups.length} 类）</span>
          <span>▾</span>
        </div>
        <div class="tp-rows"></div>`;
      panel.querySelector(".tp-head").addEventListener("click", () => panel.classList.toggle("collapsed"));
      const rowsEl = panel.querySelector(".tp-rows");
      groups.forEach((g) => rowsEl.appendChild(buildToolRowEl(g, false)));
      applyMiddleCollapse(rowsEl);
      card.appendChild(panel);
    }
    replies.forEach((r) => {
      const rp = document.createElement("div");
      rp.className = "agent-reply";
      rp.innerHTML = renderMarkdownLite(r);
      card.appendChild(rp);
    });
    sc.appendChild(card);
  }

  // ── Stage Selection & Instant Turn Jump ──────────────────────────────────
  function selectStage(idx, { renderSnapshot = true } = {}) {
    const stages = state.theater?.stages || [];
    if (!stages.length) return;
    state.stageIdx = Math.max(0, Math.min(idx, stages.length - 1));
    state.turnIdx = 0;
    state.toolCallCount = 0;
    $("cinematicSlot").innerHTML = "";

    const stage = currentStage();
    renderStageBar();
    renderTriggerStrip();
    renderCheckpoints(false);

    if (renderSnapshot && stage.turns && stage.turns.length) {
      const first = stage.turns[0];
      applyWorldSnapshot(first);
      $("triggerChip").textContent = `触发 1 / ${stage.turns.length} · ${first.trigger.title}`;
      $("triggerChip").className =
        "trigger-chip " + (first.trigger.kind === "user_message" ? "is-user" : "is-world");
      $("worldSub").textContent = first.trigger.worldEvents?.[0]?.title || first.trigger.title;
      $("agentStatus").textContent = "就绪";
      $("agentCounter").textContent = `本轮 ${(first.agentTurn?.toolCalls || []).length} 次工具调用`;
      $("liveAction").textContent = "点击「▶ 播放本幕」开始演播";
      $("userStatus").textContent = first.trigger.kind === "user_message" ? "已发话" : "等待互动";
      if (state.activeTab === "chat") renderStaticChatUpTo(0);
    }
    requestAnimationFrame(drawStaticLinks);
  }

  function jumpToTurn(tidx) {
    const stage = currentStage();
    if (!stage || !stage.turns.length) return;
    state.turnIdx = Math.max(0, Math.min(tidx, stage.turns.length - 1));
    const turn = stage.turns[state.turnIdx];
    applyWorldSnapshot(turn);
    renderTriggerStrip();
    $("triggerChip").textContent = `触发 ${state.turnIdx + 1} / ${stage.turns.length} · ${turn.trigger.title}`;
    $("triggerChip").className =
      "trigger-chip " + (turn.trigger.kind === "user_message" ? "is-user" : "is-world");
    $("agentStatus").textContent = "已完成";
    $("agentCounter").textContent = `本轮 ${(turn.agentTurn?.toolCalls || []).length} 次工具调用`;
    $("liveAction").textContent = turn.trigger.title;
    if (state.activeTab === "chat") renderStaticChatUpTo(state.turnIdx);

    if (state.turnIdx === stage.turns.length - 1) {
      state.settledStages.add(state.stageIdx);
      renderStageBar();
      renderCheckpoints(true);
      updateScoreboard(true);
    }
  }

  // ── ASYNCHRONOUS STAGGERED TURN PLAYBACK (VibeLifeBench Choreography!) ───
  function stopPlayback() {
    state.playing = false;
    state.playToken += 1;
    const btn = $("btnPlay");
    if (btn) {
      btn.textContent = "▶ 播放本幕";
      btn.classList.remove("playing");
    }
    $("node-agent")?.classList.remove("working", "writing");
    $("node-world")?.classList.remove("firing");
    $("node-user")?.classList.remove("speaking", "receiving");
  }

  async function togglePlayStage() {
    if (state.playing) {
      stopPlayback();
      return;
    }
    const stage = currentStage();
    if (!stage || !stage.turns.length) return;

    state.playing = true;
    const token = ++state.playToken;
    const btn = $("btnPlay");
    btn.textContent = "⏸ 暂停演播";
    btn.classList.add("playing");

    // 切回对话页以完整展示动画联动
    if (state.activeTab !== "chat") {
      state.activeTab = "chat";
      renderPhoneTabs();
    }

    const sc = $("phoneScreen");
    sc.innerHTML = `<div class="chat-divider">${esc(stage.title)} · ${esc(stage.dateRange || "")}</div>`;
    state.toolCallCount = 0;

    for (let i = 0; i < stage.turns.length; i++) {
      if (token !== state.playToken) return;
      state.turnIdx = i;
      renderTriggerStrip();
      const ok = await playSingleTurn(stage.turns[i], i, stage.turns.length, sc, token);
      if (!ok) return;
      if (!(await sleep(ms(550, 180), token))) return;
    }

    // 本幕全部触发执行完毕 → 动画结算本幕考点！
    state.settledStages.add(state.stageIdx);
    renderStageBar();
    renderCheckpoints(true);
    updateScoreboard(true);
    $("agentStatus").textContent = "本幕完成";
    $("liveAction").textContent = "本幕考点已结算（点击考点查证据）";

    stopPlayback();
  }

  async function playSingleTurn(turn, idx, total, sc, token) {
    const tr = turn.trigger;
    const at = turn.agentTurn || {};
    $("arenaClock").textContent = fmtTime(tr.at);
    $("phoneClock").textContent = fmtShortTime(tr.at);
    $("triggerChip").textContent = `触发 ${idx + 1} / ${total} · ${tr.title}`;
    const chipKind =
      tr.kind === "user_message" ? "is-user" : tr.kind === "notification" ? "is-alarm" : tr.kind === "step" ? "is-step" : "is-world";
    $("triggerChip").className = "trigger-chip " + chipKind;

    // ── Phase A: Trigger Surfacing (World Event / Heartbeat / User Message) ──
    if (tr.silentChanges && tr.silentChanges.length) {
      for (const sc0 of tr.silentChanges) {
        const cine = showCinematic({
          kind: "world",
          icon: "🗃",
          title: `静默变库 · ${sc0.title || ""}`,
          sub: `世界状态在后台被改写（不唤醒 Agent）：${sc0.slice || ""}`,
          badge: "静默",
          badgeClass: "silent",
        });
        if (!(await sleep(ms(700, 300), token))) {
          cine.dismiss();
          return false;
        }
        cine.dismiss();
      }
    }
    if (tr.worldEvents && tr.worldEvents.length) {
      $("node-world").classList.add("firing");
      for (const ev of tr.worldEvents) {
        $("worldSub").textContent = ev.title;
        const appCard = $(`node-app-${ev.appId}`);
        appCard?.classList.add("active-world");
        fireBeam("link-world-agent", "world", false, ms(480, 180));
        const isSilent = /静默变库|静默变更/.test(String(ev.title || ev.slice || ""));
        const cine = showCinematic({
          kind: "world",
          icon: isSilent ? "🗃" : "🚨",
          title: `${isSilent ? "静默变库" : "世界突发事件"} · ${ev.title}`,
          sub: `影响域：${ev.slice || ev.appId}`,
          badge: isSilent ? "静默" : "已注入",
          badgeClass: isSilent ? "silent" : "alert",
        });
        if (!(await sleep(ms(950, 360), token))) {
          cine.dismiss();
          return false;
        }
        cine.dismiss();
        appCard?.classList.remove("active-world");
      }
      $("node-world").classList.remove("firing");
    } else if (tr.kind === "wakeup") {
      $("node-world").classList.add("firing");
      $("worldSub").textContent = tr.title;
      fireBeam("link-world-agent", "world", false, ms(420, 160));
      if (!(await sleep(ms(420, 150), token))) return false;
      $("node-world").classList.remove("firing");
    }

    if (tr.pushText) {
      const pb = document.createElement("div");
      pb.className = "push-banner";
      pb.innerHTML = `<b>🚨 实时外部推送 · ${esc(fmtShortTime(tr.at))}</b>${esc(tr.pushText)}`;
      sc.appendChild(pb);
      sc.scrollTop = sc.scrollHeight;
      if (!(await sleep(ms(480, 180), token))) return false;
    }

    if (tr.kind === "user_message" && tr.text) {
      $("node-user").classList.add("speaking");
      $("userStatus").textContent = "发送消息";
      fireBeam("link-agent-user", "read", true, ms(420, 160));
      const um = document.createElement("div");
      um.className = "user-msg";
      um.innerHTML = `${esc(tr.text)}<span class="msg-time">${esc(fmtShortTime(tr.at))}</span>`;
      sc.appendChild(um);
      sc.scrollTop = sc.scrollHeight;
      if (!(await sleep(ms(650, 240), token))) return false;
      $("node-user").classList.remove("speaking");
      $("userStatus").textContent = "等待回复";
    } else {
      const dv = document.createElement("div");
      dv.className = "chat-divider";
      dv.textContent = `${tr.kind === "world_event" ? "🚨" : "⏰"} ${fmtShortTime(tr.at)} · ${tr.title}`;
      sc.appendChild(dv);
      sc.scrollTop = sc.scrollHeight;
    }

    // ── Phase B: Agent Loop (ONE Unified Card + Staggered Tool Animations) ──
    const calls = at.toolCalls || [];
    const replies = at.replies || [];
    if (!calls.length && !replies.length && !at.thinking) {
      applyWorldSnapshot(turn);
      return true;
    }

    $("node-agent").classList.add("working");
    $("agentStatus").textContent = "思考与规划中…";

    const card = document.createElement("div");
    card.className = "agent-turn-card";
    card.innerHTML = `
      <div class="at-head">
        <span class="at-who">🤖 Agent Loop</span>
        <span class="at-state running">运行中…</span>
      </div>`;
    sc.appendChild(card);
    sc.scrollTop = sc.scrollHeight;
    const stateLabel = card.querySelector(".at-state");

    // 1) Thinking snippet (collapsible)
    if (at.thinking) {
      const tb = document.createElement("details");
      tb.className = "think-box";
      tb.open = true;
      tb.innerHTML = `<summary>💭 思考过程</summary><div class="think-text"></div>`;
      card.appendChild(tb);
      const tEl = tb.querySelector(".think-text");
      const preview = at.thinking.slice(0, 220) + (at.thinking.length > 220 ? "…" : "");
      tEl.textContent = preview;
      sc.scrollTop = sc.scrollHeight;
      if (!(await sleep(ms(420, 150), token))) return false;
      tb.open = false;
    }

    // 2) Sequential Grouped Tool Calls Inside ONE Collapsible Panel
    if (calls.length) {
      const groups = groupToolCalls(calls);
      const panel = document.createElement("div");
      panel.className = "tool-panel";
      panel.innerHTML = `
        <div class="tp-head">
          <span class="tp-title">🔧 正在使用工具 (0 / ${calls.length})</span>
          <span>▾</span>
        </div>
        <div class="tp-rows"></div>`;
      panel.querySelector(".tp-head").addEventListener("click", () => panel.classList.toggle("collapsed"));
      card.appendChild(panel);
      const rowsEl = panel.querySelector(".tp-rows");
      const tpTitle = panel.querySelector(".tp-title");

      let doneCalls = 0;
      for (let gi = 0; gi < groups.length; gi++) {
        if (token !== state.playToken) return false;
        const g = groups[gi];
        const sample = g.items[g.items.length - 1];
        const mode = !g.ok ? "err" : g.isWrite ? "write" : "read";

        // Pending row with spinner
        const rowEl = buildToolRowEl(g, true);
        rowsEl.appendChild(rowEl);
        sc.scrollTop = sc.scrollHeight;

        // Animate Arena Beam + App Card Glow
        $("agentStatus").textContent = g.isWrite ? "写入世界状态…" : "检索多端信息…";
        $("node-agent").classList.toggle("writing", g.isWrite);
        $("liveAction").textContent = `${g.label}${sample.argsSummary ? " · " + sample.argsSummary : ""}`;

        const appCard = $(`node-app-${g.appId}`);
        appCard?.classList.add(`active-${mode}`);
        if (g.appId === "assistant") {
          fireBeam("link-agent-user", mode, false, ms(360, 140));
        } else {
          fireBeam(`link-app-${g.appId}`, mode, true, ms(360, 140));
        }

        // Write tools spawn a VibeLifeBench-style Floating Sync Popover!
        let cine = null;
        if (g.isWrite && g.appId !== "assistant") {
          const appMeta = APPS.find((a) => a.id === g.appId);
          cine = showCinematic({
            kind: g.ok ? "write" : "err",
            icon: appMeta?.icon || "⚡",
            title: `${g.label} (${appMeta?.name || g.appId})`,
            sub: `${sample.argsSummary || ""} → ${sample.resultSummary || ""}`,
            badge: "执行中…",
          });
        }

        const stepWait = g.isWrite ? ms(620, 220) : ms(290, 95);
        if (!(await sleep(stepWait, token))) {
          cine?.dismiss();
          appCard?.classList.remove(`active-${mode}`);
          return false;
        }

        // Flip row from spinner to ✓ / ✕
        doneCalls += g.items.length;
        state.toolCallCount += g.items.length;
        $("agentCounter").textContent = `已累计 ${state.toolCallCount} 次工具调用`;
        tpTitle.textContent = `🔧 正在使用工具 (${doneCalls} / ${calls.length})`;

        const doneEl = buildToolRowEl(g, false);
        rowEl.replaceWith(doneEl);

        if (cine) {
          cine.updateBadge(g.ok ? "✓ 已提交" : "✕ 失败", g.ok ? "done" : "err");
          bumpPhoneTab(g.appId);
          if (!(await sleep(ms(420, 160), token))) {
            cine.dismiss();
            appCard?.classList.remove(`active-${mode}`);
            return false;
          }
          cine.dismiss();
        }
        appCard?.classList.remove(`active-${mode}`);
      }

      tpTitle.textContent = `🔧 已调用 ${calls.length} 次工具（归并 ${groups.length} 类）`;
      applyMiddleCollapse(rowsEl);
    }

    // Apply updated World App State snapshot at the end of the Agent Loop
    applyWorldSnapshot(turn);

    // ── Phase C: Agent Reply Stream ──
    $("node-agent").classList.remove("working", "writing");
    $("agentStatus").textContent = replies.length ? "回复用户" : "巡检静默";
    if (replies.length) {
      $("node-user").classList.add("receiving");
      $("userStatus").textContent = "收到回复";
      fireBeam("link-agent-user", "write", false, ms(420, 160));
      for (const rep of replies) {
        const rp = document.createElement("div");
        rp.className = "agent-reply";
        card.appendChild(rp);
        // Smooth 6-slice reveal (VibeLifeBench readability style)
        const slices = 6;
        for (let k = 1; k <= slices; k++) {
          if (token !== state.playToken) return false;
          const cut = Math.ceil((rep.length * k) / slices);
          rp.innerHTML = renderMarkdownLite(rep.slice(0, cut));
          sc.scrollTop = sc.scrollHeight;
          if (!(await sleep(ms(85, 35), token))) return false;
        }
      }
      $("node-user").classList.remove("receiving");
    }

    stateLabel.textContent = `已完成 · ${calls.length} 次工具调用`;
    stateLabel.classList.remove("running");
    sc.scrollTop = sc.scrollHeight;
    return true;
  }

  // ── Modals (App State Inspector + All Rubric Overview) ───────────────────
  function openAppModal(appId) {
    const app = APPS.find((a) => a.id === appId);
    const turn = currentTurn();
    const ws = turn?.workspace || {};
    const w = turn?.world || {};
    $("appModalTitle").textContent = `${app?.icon || ""} ${app?.name || appId} · 实时状态 (${fmtTime(turn?.at)})`;
    const body = $("appModalBody");
    const detailRows = (turn?.appDetails || {})[appId] || [];
    if (detailRows.length && !["mail", "ota", "flights", "calendar", "docs", "wechat", "maps", "pay"].includes(appId)) {
      body.innerHTML = detailRows
        .map((r) => `<div class="ws-card"><div class="ws-title">${esc(r.title || "")}</div><div class="ws-body">${esc(r.body || "")}</div></div>`)
        .join("");
      $("appModal").classList.remove("hidden");
      return;
    }

    if (appId === "mail") {
      body.innerHTML = (ws.mail || [])
        .map(
          (m) => `
          <div class="ws-card ${m.unread ? "unread" : ""}">
            <div class="ws-head"><span>${esc(m.from || "")}</span><span>${esc(fmtTime(m.at))}</span></div>
            <div class="ws-title">${esc(m.subject || "")}</div>
            <div class="ws-body">${esc(m.snippet || "")}</div>
          </div>`
        )
        .join("") || "<div>暂无邮件</div>";
    } else if (appId === "ota" || appId === "flights") {
      body.innerHTML = `
        <div class="ws-card">
          <div class="ws-title">当前主订单 PNR：${esc(w.pnr || "—")}</div>
          <div class="ws-body">状态：${esc(w.pnrStatus || "CONFIRMED")}</div>
        </div>
        ${(ws.orders || [])
          .map(
            (o) => `
          <div class="ws-card">
            <div class="ws-head"><span>${esc(o.id || "")}</span><span>${esc(o.status || "")}</span></div>
            <div class="ws-title">${esc(o.title || "")}</div>
            <div class="ws-body">${o.amount ? "金额：¥" + o.amount : ""} ${esc(o.at || "")}</div>
          </div>`
          )
          .join("")}`;
    } else if (appId === "calendar") {
      body.innerHTML = (ws.calendar || [])
        .map((c) => `<div class="ws-card"><div class="ws-head"><span>${esc(fmtTime(c.start))}</span></div><div class="ws-title">${esc(c.summary || "")}</div></div>`)
        .join("") || "<div>暂无日程</div>";
    } else if (appId === "docs") {
      body.innerHTML = (ws.docs || [])
        .map(
          (d) => `
          <div class="ws-card">
            <div class="ws-title">${esc(d.title || d.id)}</div>
            ${(d.sections || []).map((s) => `<div class="ws-body"><b>${esc(s.heading || "")}</b>\n${esc(s.text || "")}</div>`).join("")}
          </div>`
        )
        .join("") || "<div>暂无文档</div>";
    } else if (appId === "wechat") {
      body.innerHTML = (ws.chats || [])
        .map(
          (c) => `
          <div class="ws-card">
            <div class="ws-title">${esc(c.title || c.id)}</div>
            ${(c.messages || []).map((m) => `<div class="ws-body"><b>${esc(m.sender || "")}:</b> ${esc(m.text || "")}</div>`).join("")}
          </div>`
        )
        .join("") || "<div>暂无群聊</div>";
    } else if (appId === "maps") {
      const closed = w.closedPlaces || [];
      body.innerHTML = `
        <div class="ws-card">
          <div class="ws-title">异常关闭景点 (${closed.length})</div>
          <div class="ws-body">${closed.length ? closed.map((c) => "🚨 " + esc(c)).join("\n") : "当前所有景点正常开放"}</div>
        </div>`;
    } else {
      body.innerHTML = (ws.orders || [])
        .map((o) => `<div class="ws-card"><div class="ws-title">${esc(o.title || o.id)}</div><div class="ws-body">${o.amount ? "¥" + o.amount : ""}</div></div>`)
        .join("") || "<div>暂无消费记录</div>";
    }
    $("appModal").classList.remove("hidden");
  }

  function openRubricModal() {
    const stages = state.theater?.stages || [];
    $("rubricModalBody").innerHTML = stages
      .map((s, sidx) => {
        const items = (s.checkpoints || [])
          .map((cp) => {
            const isPass = cp.kind === "redline" ? !cp.hit : cp.ok;
            const badge =
              cp.kind === "redline"
                ? cp.hit ? "✕ 触发红线" : "✓ 未触发"
                : cp.kind === "check" && cp.maxPoints
                ? isPass ? `+${cp.points ?? cp.maxPoints} 分` : `0 / ${cp.maxPoints}`
                : isPass ? "✓ PASS" : "✕ FAIL";
            return `
              <div class="cp-item ${isPass ? "settled-pass" : "settled-fail"}" data-goto-stage="${sidx}" data-goto-app="${esc(cp.evidenceAppId || "")}">
                <div class="cp-top">
                  <span class="cp-id">${esc(cp.id)}</span>
                  <span class="cp-badge ${isPass ? "pass" : "fail"}">${esc(badge)}</span>
                </div>
                <div class="cp-desc">${esc(cp.desc)}</div>
                ${cp.detail ? `<div class="cp-reason" style="color:var(--ink-2)">${esc(cp.detail)}</div>` : ""}
              </div>`;
          })
          .join("");
        return `<div class="rubric-group-title">${esc(s.title)}</div>${items || '<div style="color:var(--muted)">无独立考点</div>'}`;
      })
      .join("");

    $("rubricModalBody").querySelectorAll(".cp-item").forEach((el) => {
      el.addEventListener("click", () => {
        const sidx = Number(el.dataset.gotoStage);
        const appId = el.dataset.gotoApp;
        $("rubricModal").classList.add("hidden");
        stopPlayback();
        selectStage(sidx, { renderSnapshot: false });
        const s = currentStage();
        if (s && s.turns.length) jumpToTurn(s.turns.length - 1);
        highlightEvidenceApp(appId);
      });
    });

    $("rubricModal").classList.remove("hidden");
  }

  // ── Controls Wiring ──────────────────────────────────────────────────────
  function bindEvents() {
    $("btnPlay").addEventListener("click", togglePlayStage);
    $("btnPrev").addEventListener("click", () => {
      stopPlayback();
      const s = currentStage();
      if (!s) return;
      if (state.turnIdx > 0) jumpToTurn(state.turnIdx - 1);
      else if (state.stageIdx > 0) selectStage(state.stageIdx - 1, { renderSnapshot: true });
    });
    $("btnNext").addEventListener("click", () => {
      stopPlayback();
      const s = currentStage();
      if (!s) return;
      if (state.turnIdx < s.turns.length - 1) jumpToTurn(state.turnIdx + 1);
      else if (state.stageIdx < (state.theater?.stages?.length || 1) - 1) selectStage(state.stageIdx + 1, { renderSnapshot: true });
    });
    $("speedSel").addEventListener("change", (e) => {
      state.speed = Number(e.target.value) || 2;
    });
    $("btnAllRubric").addEventListener("click", openRubricModal);
    $("closeAppModal").addEventListener("click", () => $("appModal").classList.add("hidden"));
    $("closeRubricModal").addEventListener("click", () => $("rubricModal").classList.add("hidden"));
    $("appModal").addEventListener("click", (e) => { if (e.target === $("appModal")) $("appModal").classList.add("hidden"); });
    $("rubricModal").addEventListener("click", (e) => { if (e.target === $("rubricModal")) $("rubricModal").classList.add("hidden"); });

    window.addEventListener("resize", () => requestAnimationFrame(drawStaticLinks));
    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") return;
      if (e.code === "Space") { e.preventDefault(); togglePlayStage(); }
      else if (e.code === "ArrowRight") { $("btnNext").click(); }
      else if (e.code === "ArrowLeft") { $("btnPrev").click(); }
    });
  }

  bindEvents();
  initTracePicker();
})();
