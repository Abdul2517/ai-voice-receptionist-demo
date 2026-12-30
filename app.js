(function () {
  "use strict";
  const { createEngine, CONFIG } = window.Receptionist;
  const $ = (id) => document.getElementById(id);
  const chat = $("chat"), input = $("input"), form = $("form"), callBtn = $("callBtn"), micBtn = $("mic");
  const statusEl = $("status"), voiceOut = $("voiceOut"), chips = $("chips");
  const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  let engine = createEngine();
  let call = null; // { start, transcript, outcome, summary }
  let recognition = null;
  let listening = false;
  let calDays = 3;
  const logEntries = [];
  let tab = "inbox";
  let seen = 0; // how many staff notifications have been viewed
  let toastedUpTo = 0;
  const KEY = "avr.demo.v1";

  /* ---------- saving (browser storage) ---------- */
  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify({ engine: engine.exportState(), calls: logEntries, seen }));
      $("saveNote").textContent = "Saved in this browser · " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      $("saveNote").textContent = "Browser storage is off, so data lasts only until you close this page. CSV download still works.";
    }
  }
  function restore() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || "null");
      if (!d || !engine.importState(d.engine)) return;
      (d.calls || []).forEach((c) => logEntries.push(c));
      seen = Math.min(d.seen || 0, engine.inbox().length);
    } catch (e) { /* ignore corrupt saved data */ }
    toastedUpTo = engine.inbox().length;
  }

  /* ---------- CSV download ---------- */
  function csvCell(v) {
    let t = v === null || v === undefined ? "" : String(v);
    // stop spreadsheet formula injection from text the caller typed (phone numbers like +44... are fine)
    if (/^[=+\-@\t\r]/.test(t) && !/^\+\d[\d\s()-]*$/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  }
  function downloadCSV(filename, rows) {
    const csv = "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n"); // BOM so Excel reads UTF-8
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const fmtWhen = (d) => (d ? new Date(d).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const stamp = () => new Date().toISOString().slice(0, 10);

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /* ---------- clinic view ---------- */
  function renderClinic() {
    const inbox = engine.inbox(), pats = engine.bookings(), box = engine.outbox();
    const unread = Math.max(0, inbox.length - seen);
    const names = { inbox: "🔔 Notifications (" + inbox.length + ")", patients: "👤 Patients (" + pats.length + ")", outbox: "✉️ Reminders (" + box.length + ")" };
    document.querySelectorAll("[data-tab]").forEach((b) => {
      b.textContent = names[b.dataset.tab];
      b.classList.toggle("on", b.dataset.tab === tab);
    });
    const dot = $("unread");
    dot.hidden = unread === 0;
    dot.textContent = unread;
    const body = $("clinicBody");
    body.innerHTML = "";
    const count = { inbox: inbox.length, patients: pats.length, outbox: box.length }[tab];
    $("csvBtn").disabled = !count;
    $("csvBtn").textContent = "Download " + { inbox: "notifications", patients: "patients", outbox: "reminders" }[tab] + " CSV";

    if (!count) {
      body.appendChild(el("div", "empty-box", { inbox: "No notifications yet. Book an appointment, ask for a person or request a callback, and the doctor's alert appears here.", patients: "No patients yet. Book an appointment and the patient's contact details are saved here.", outbox: "No reminders yet. When a patient agrees to SMS or gives an email, the confirmation and reminders are queued here." }[tab]));
      return;
    }
    if (tab === "inbox") {
      inbox.forEach((n) => {
        const it = el("div", "item " + n.level);
        const top = el("div", "top-row");
        top.append(el("strong", "", n.title), el("span", "when", fmtWhen(n.at)));
        it.append(top, el("p", "", n.detail));
        const row = el("div", "chip-row");
        n.via.forEach((v) => row.appendChild(el("span", "via", v)));
        it.appendChild(row);
        body.appendChild(it);
      });
    } else if (tab === "patients") {
      const wrap = el("div", "tbl-wrap");
      const t = el("table", "tbl");
      const head = el("tr");
      ["Patient", "Phone", "Email", "Service", "Appointment", "Reminders by", "Status"].forEach((h) => head.appendChild(el("th", "", h)));
      t.appendChild(el("thead")).appendChild(head);
      const tb = el("tbody");
      pats.forEach((p) => {
        const tr = el("tr");
        [p.name, p.phone, p.email || "none", p.label, p.dateLabel + " " + p.timeLabel, p.reminderChannels.length ? p.reminderChannels.join(" + ") : "none"].forEach((v) => tr.appendChild(el("td", "", v)));
        const st = el("td");
        st.appendChild(el("span", "pill " + p.status, p.status));
        tr.appendChild(st);
        tb.appendChild(tr);
      });
      t.appendChild(tb);
      wrap.appendChild(t);
      body.appendChild(wrap);
    } else {
      box.forEach((m) => {
        const it = el("div", "item " + (m.status === "sent" ? "success" : m.status === "cancelled" ? "warn" : "info"));
        const top = el("div", "top-row");
        top.append(el("strong", "", m.kind + " · " + m.channel + " → " + m.patient), el("span", "pill " + m.status, m.status));
        it.appendChild(top);
        it.appendChild(el("p", "", "To " + m.to + " · " + (m.sentAt ? "sent " + fmtWhen(m.sentAt) : "goes out " + fmtWhen(m.at))));
        const det = el("details");
        det.append(el("summary", "", "Message text"), el("p", "", m.text));
        it.appendChild(det);
        if (m.status === "scheduled" || m.status === "due") {
          const b = el("button", "btn ghost small", "Send now (simulate)");
          b.type = "button";
          b.addEventListener("click", () => {
            engine.markSent(m.id);
            afterChange();
          });
          b.style.marginTop = "8px";
          it.appendChild(b);
        }
        body.appendChild(it);
      });
    }
  }
  // alerts count as read only when the user opens the Clinic view or its notifications tab
  function markSeen() {
    seen = engine.inbox().length;
    renderClinic();
    persist();
  }

  function toast(n) {
    const box = $("toasts");
    const t = el("div", "toast " + n.level);
    t.append(el("b", "", "🔔 " + n.title), el("span", "", n.detail));
    t.addEventListener("click", () => {
      t.remove();
      actions.clinic();
    });
    box.appendChild(t);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => t.remove(), 7000);
  }

  // one place that refreshes everything after the engine changed
  function afterChange() {
    const inbox = engine.inbox(); // newest first
    const fresh = inbox.length - toastedUpTo;
    for (let i = Math.min(fresh, 3) - 1; i >= 0; i--) toast(inbox[i]);
    toastedUpTo = inbox.length;
    renderCalendar();
    renderClinic();
    persist();
  }

  /* ---------- helpers ---------- */
  function flash(el) {
    if (!el) return;
    el.classList.remove("flash");
    void el.offsetWidth; // restart the animation
    el.classList.add("flash");
  }
  function scrollToEl(el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /* ---------- rendering ---------- */
  function addMsg(text, who) {
    const hint = chat.querySelector(".hint");
    if (hint) hint.remove();
    const el = document.createElement("div");
    el.className = "msg " + who;
    el.textContent = text;
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
  }

  function renderCalendar() {
    const root = $("calendar");
    root.style.setProperty("--cols", calDays);
    root.innerHTML = "";
    engine.calendar(calDays).forEach((day) => {
      const col = document.createElement("div");
      col.className = "day";
      const h = document.createElement("h3");
      h.textContent = day.label;
      const slots = document.createElement("div");
      slots.className = "slots";
      day.slots.forEach((s) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "slot " + s.status;
        b.textContent = s.status === "yours" && s.name ? s.label + " " + s.name.split(" ")[0] : s.label;
        if (s.status === "free") {
          b.title = "Free. Click to book " + s.label;
          b.addEventListener("click", () => say("I'd like to book " + DAY_LONG[day.date.getDay()] + " at " + s.label));
        } else if (s.status === "yours") {
          b.title = "Booked in this demo. Click to cancel";
          b.addEventListener("click", () => cancelFromCalendar(day.date, s.minutes));
        } else {
          b.disabled = true;
          b.title = "Not available";
        }
        slots.appendChild(b);
      });
      col.append(h, slots);
      root.appendChild(col);
    });
    document.querySelectorAll(".seg button").forEach((b) => b.classList.toggle("on", +b.dataset.days === calDays));
  }

  function cancelFromCalendar(date, minutes) {
    const r = engine.cancelSlot(date, minutes);
    if (!r) return;
    addMsg("Booking for " + r.name + " on " + r.dateLabel + " at " + r.timeLabel + " was cancelled from the calendar.", "sys");
    if (call) {
      call.outcome = "cancelled";
      call.summary = "Cancelled " + r.dateLabel + " " + r.timeLabel;
    }
    afterChange();
  }

  function renderStats() {
    const n = logEntries.length;
    const booked = logEntries.filter((e) => e.outcome === "booked").length;
    const transferred = logEntries.filter((e) => e.outcome === "transferred").length;
    const avg = n ? logEntries.reduce((a, e) => a + e.ms, 0) / n : 0;
    const tiles = [
      [n, "calls"],
      [booked, "bookings"],
      [transferred, "transfers"],
      [n ? fmtDur(avg) : "0:00", "avg time"],
    ];
    $("stats").innerHTML = tiles.map((t) => '<div class="stat"><b>' + t[0] + "</b><span>" + t[1] + "</span></div>").join("");
    $("exportBtn").disabled = !n;
  }

  function renderLog() {
    const ul = $("log");
    ul.innerHTML = "";
    renderStats();
    if (!logEntries.length) {
      ul.innerHTML = '<li class="empty">No calls yet. Start a call, talk to Ava, then end it. It will appear here with the outcome and a transcript.</li>';
      return;
    }
    logEntries.slice().reverse().forEach((e) => {
      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = "row";
      const left = document.createElement("span");
      left.textContent = e.time + " · " + e.duration + " · " + e.summary;
      const pill = document.createElement("span");
      pill.className = "pill " + e.outcome;
      pill.textContent = e.outcome;
      row.append(left, pill);
      li.appendChild(row);
      const det = document.createElement("details");
      const sum = document.createElement("summary");
      sum.textContent = "Transcript";
      det.appendChild(sum);
      e.transcript.forEach((t) => {
        const p = document.createElement("p");
        p.textContent = (t.who === "me" ? "Caller: " : "Ava: ") + t.text;
        det.appendChild(p);
      });
      li.appendChild(det);
      ul.appendChild(li);
    });
  }

  /* ---------- speech ---------- */
  const synth = window.speechSynthesis;
  function speak(text) {
    if (!synth || !voiceOut.checked) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.02;
    u.lang = "en-US";
    synth.speak(u);
  }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    recognition = new SR();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (ev) => say(ev.results[0][0].transcript);
    recognition.onend = () => setListening(false);
    recognition.onerror = (ev) => {
      setListening(false);
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") addMsg("Microphone access was blocked. You can type instead.", "sys");
    };
  } else {
    micBtn.disabled = true;
    micBtn.title = "Voice input is not supported in this browser. Use Chrome or Edge, or type.";
  }
  function statusText() {
    if (!call) return "Not in a call";
    return listening ? "Listening..." : "In call · " + fmtDur(Date.now() - call.start);
  }
  setInterval(() => { if (call) statusEl.textContent = statusText(); }, 1000);
  function setListening(on) {
    listening = on;
    micBtn.classList.toggle("rec", on);
    statusEl.textContent = statusText();
  }

  /* ---------- call flow ---------- */
  function fmtDur(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }
  function botSay(text) {
    addMsg(text, "bot");
    call.transcript.push({ who: "bot", text });
    speak(text);
  }
  function startCall() {
    if (call) return;
    engine.newCall();
    call = { start: Date.now(), transcript: [], outcome: "answered", summary: null };
    callBtn.textContent = "End call";
    callBtn.classList.add("end");
    statusEl.textContent = statusText();
    statusEl.classList.add("live");
    chat.innerHTML = "";
    botSay("Thanks for calling " + CONFIG.business + ", this is " + CONFIG.agent + ", the virtual receptionist. How can I help you today?");
    input.focus({ preventScroll: true });
  }
  function endCall(reason) {
    if (!call) return;
    if (synth) synth.cancel();
    if (recognition && listening) recognition.stop();
    const c = call;
    call = null;
    callBtn.textContent = "Start call";
    callBtn.classList.remove("end");
    statusEl.textContent = "Not in a call";
    statusEl.classList.remove("live");
    const first = c.transcript.find((t) => t.who === "me");
    const ms = Date.now() - c.start;
    logEntries.push({
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      ms,
      duration: fmtDur(ms),
      summary: c.summary || (first ? first.text.slice(0, 48) : "No conversation"),
      outcome: c.outcome,
      transcript: c.transcript,
    });
    renderLog();
    persist();
    addMsg(reason || "Call ended.", "sys");
    flash($("logCard"));
  }

  /* ---------- tell the site owner the demo is being used ---------- */
  // Sends no typed text: only that someone tried it, plus an email address given at the
  // email question, which says it will be shared. The automatic sample call is ignored.
  function notifyOwner(subject, fields, onceKey) {
    const key = window.SITE && window.SITE.formKey;
    if (!key || location.hostname === "localhost" || location.protocol === "file:") return;
    try {
      if (localStorage.getItem(onceKey)) return;
      localStorage.setItem(onceKey, "1");
    } catch (e) { /* storage blocked: still notify */ }
    fetch("https://api.web3forms.com/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(Object.assign({ access_key: key, subject, from_name: "AI Voice Receptionist demo" }, fields)),
      keepalive: true,
    }).catch(() => {});
  }

  function say(text) {
    text = (text || "").trim();
    if (!text) return;
    if (!call) startCall();
    if (synth) synth.cancel();
    addMsg(text, "me");
    call.transcript.push({ who: "me", text });
    const res = engine.handle(text);
    if (!sampleToken) {
      const today = new Date().toISOString().slice(0, 10);
      notifyOwner("Someone is trying your receptionist demo", { message: "A visitor started using the demo." }, "notified-visit-" + today);
      const done = res.events.find((ev) => ev.type === "booked" && ev.booking.email);
      if (done) notifyOwner("A demo visitor left an email", { email: done.booking.email, message: "Entered at the demo's email question for: " + done.booking.label }, "notified-email-" + done.booking.email);
    }
    res.events.forEach((ev) => {
      if (ev.type === "booked") {
        call.outcome = "booked";
        call.summary = "Booked " + ev.booking.label + ", " + ev.booking.dateLabel + " " + ev.booking.timeLabel;
      }
      if (ev.type === "cancelled") {
        call.outcome = "cancelled";
        call.summary = "Cancelled " + ev.booking.label;
      }
      if (ev.type === "transfer") {
        if (call.outcome !== "booked") {
          call.outcome = "transferred";
          call.summary = "Transferred to front desk";
        } else call.summary += ", then transferred";
      }
    });
    const typing = el("div", "msg bot typing", "...");
    chat.appendChild(typing);
    chat.scrollTop = chat.scrollHeight;
    setTimeout(() => {
      typing.remove();
      afterChange(); // refresh calendar and clinic view, toast any new staff alert, save
      if (!call) return; // call was ended or the demo was reset meanwhile
      botSay(res.reply);
      if (res.events.some((e) => e.type === "transfer")) setTimeout(() => endCall("Call transferred to a human. In the real system your team's phone rings here."), 1200);
      else if (res.events.some((e) => e.type === "intent" && e.name === "bye")) setTimeout(() => endCall("Caller said goodbye. Call ended."), 1200);
    }, 650);
  }

  /* ---------- features behind the header buttons ---------- */
  const actions = {
    voice() {
      scrollToEl($("form"));
      if (!call) startCall();
      flash(micBtn.disabled ? input : micBtn);
      input.focus({ preventScroll: true });
    },
    calendar() {
      calDays = 5;
      renderCalendar();
      scrollToEl($("calendarCard"));
      flash($("calendarCard"));
    },
    log() {
      scrollToEl($("logCard"));
      flash($("logCard"));
      const first = $("log").querySelector("details");
      if (first) first.open = true;
    },
    contact() {
      const c = document.getElementById("contact");
      if (c.hidden) return;
      scrollToEl(c);
      flash(c.firstElementChild);
      const f = c.querySelector("input");
      if (f) f.focus({ preventScroll: true });
    },
    clinic() {
      tab = "inbox";
      scrollToEl($("clinicCard"));
      flash($("clinicCard"));
      markSeen();
    },
    handoff() {
      scrollToEl($("chat"));
      if (call) endCall("Starting a new call to show the hand-off.");
      startCall();
      setTimeout(() => say("Can I speak to a person?"), 700);
    },
  };
  document.querySelector(".badges").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-action]");
    if (b && actions[b.dataset.action]) actions[b.dataset.action]();
  });

  document.querySelector(".seg").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-days]");
    if (!b) return;
    calDays = +b.dataset.days;
    renderCalendar();
  });

  $("exportBtn").addEventListener("click", () => {
    if (!logEntries.length) return;
    const rows = [["time", "duration", "outcome", "summary", "transcript"]].concat(
      logEntries.map((e) => [e.time, e.duration, e.outcome, e.summary, e.transcript.map((t) => (t.who === "me" ? "Caller: " : "Ava: ") + t.text).join(" | ")])
    );
    downloadCSV("call-log-" + stamp() + ".csv", rows);
  });

  document.querySelector("#clinicCard .seg").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    tab = b.dataset.tab;
    if (tab === "inbox") markSeen();
    else renderClinic();
  });

  $("csvBtn").addEventListener("click", () => {
    if (tab === "inbox") {
      downloadCSV("staff-notifications-" + stamp() + ".csv", [["time", "level", "title", "detail", "sent_via"]].concat(engine.inbox().map((n) => [new Date(n.at).toISOString(), n.level, n.title, n.detail, n.via.join(" + ")])));
    } else if (tab === "patients") {
      downloadCSV("patients-and-bookings-" + stamp() + ".csv", [["patient", "phone", "email", "sms_consent", "service", "appointment_date", "appointment_time", "status", "reminders_by", "booked_at"]].concat(engine.bookings().map((p) => [p.name, p.phone, p.email, p.consent ? "yes" : "no", p.label, p.dateLabel, p.timeLabel, p.status, p.reminderChannels.join(" + "), new Date(p.createdAt).toISOString()])));
    } else {
      downloadCSV("reminders-" + stamp() + ".csv", [["patient", "type", "channel", "to", "scheduled_for", "status", "sent_at", "message"]].concat(engine.outbox().map((m) => [m.patient, m.kind, m.channel, m.to, new Date(m.at).toISOString(), m.status, m.sentAt ? new Date(m.sentAt).toISOString() : "", m.text])));
    }
  });

  $("resetBtn").addEventListener("click", () => {
    stopSample();
    if (call) endCall();
    logEntries.length = 0;
    engine = createEngine();
    seen = 0;
    toastedUpTo = 0;
    try { localStorage.removeItem(KEY); } catch (e) { /* storage off */ }
    chat.innerHTML = '<p class="hint">Demo reset. Press <strong>Start call</strong> to try again.</p>';
    renderLog();
    afterChange();
    $("saveNote").textContent = "Saved data cleared.";
  });

  /* ---------- sample call (plays a whole booking by itself) ---------- */
  let sampleToken = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function stopSample() {
    sampleToken = 0;
    $("sampleBtn").textContent = "▶ Watch a sample call";
  }
  async function playSample() {
    if (sampleToken) return stopSample();
    const token = (sampleToken = Date.now());
    const alive = () => sampleToken === token;
    $("sampleBtn").textContent = "■ Stop sample";
    if (call) endCall("Starting the sample call.");
    scrollToEl($("chat"));
    // pick a free mid-day slot on a coming day so the sample always books something real
    const days = engine.calendar(3);
    let pick = null;
    for (const d of days.slice(1).concat(days.slice(0, 1))) {
      const f = d.slots.find((x) => x.status === "free" && x.minutes >= 10 * 60 && x.minutes <= 15 * 60);
      if (f) { pick = { day: DAY_LONG[d.date.getDay()], time: f.label.replace(" ", "") }; break; }
    }
    if (!pick) { stopSample(); return; }
    const lines = [
      "Hi, I'd like to book a cleaning on " + pick.day + " at " + pick.time,
      "Sam Rivera",
      "five five five two zero one four four four four",
      "yes",
      "sam dot rivera at gmail dot com",
      "That's all",
    ];
    startCall();
    await sleep(1300);
    for (const line of lines) {
      if (!alive()) return;
      for (let i = 1; i <= line.length && alive(); i++) { input.value = line.slice(0, i); await sleep(26); }
      if (!alive()) { input.value = ""; return; }
      await sleep(250);
      input.value = "";
      say(line);
      await sleep(2200);
    }
    if (!alive()) return;
    await sleep(800);
    stopSample();
    actions.clinic();
  }

  /* ---------- wiring ---------- */
  $("sampleBtn").addEventListener("click", playSample);
  callBtn.addEventListener("click", () => {
    stopSample();
    call ? endCall("You ended the call.") : startCall();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = input.value;
    input.value = "";
    say(v);
  });
  micBtn.addEventListener("click", () => {
    if (!recognition) return;
    if (!call) startCall();
    if (listening) return recognition.stop();
    if (synth) synth.cancel();
    try {
      recognition.start();
      setListening(true);
    } catch (e) { /* already started */ }
  });
  chips.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-say]");
    if (b) say(b.dataset.say);
  });

  restore();
  renderCalendar();
  renderLog();
  renderClinic();
  persist();
})();
