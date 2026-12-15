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
    renderCalendar();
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
  function setListening(on) {
    listening = on;
    micBtn.classList.toggle("rec", on);
    statusEl.textContent = call ? (on ? "Listening..." : "In call") : "Not in a call";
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
    call = { start: Date.now(), transcript: [], outcome: "answered", summary: null };
    callBtn.textContent = "End call";
    callBtn.classList.add("end");
    statusEl.textContent = "In call";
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
    addMsg(reason || "Call ended.", "sys");
    flash($("logCard"));
  }

  function say(text) {
    text = (text || "").trim();
    if (!text) return;
    if (!call) startCall();
    if (synth) synth.cancel();
    addMsg(text, "me");
    call.transcript.push({ who: "me", text });
    const res = engine.handle(text);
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
    setTimeout(() => {
      if (!call) return; // call was ended or the demo was reset meanwhile
      botSay(res.reply);
      renderCalendar();
      if (res.events.some((e) => e.type === "transfer")) setTimeout(() => endCall("Call transferred to a human. In the real system your team's phone rings here."), 1200);
      else if (res.events.some((e) => e.type === "intent" && e.name === "bye")) setTimeout(() => endCall("Caller said goodbye. Call ended."), 1200);
    }, 350);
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
    const esc = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const rows = [["time", "duration", "outcome", "summary", "transcript"]].concat(
      logEntries.map((e) => [e.time, e.duration, e.outcome, e.summary, e.transcript.map((t) => (t.who === "me" ? "Caller: " : "Ava: ") + t.text).join(" | ")])
    );
    const csv = rows.map((r) => r.map(esc).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "call-log.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("resetBtn").addEventListener("click", () => {
    if (call) endCall();
    logEntries.length = 0;
    engine = createEngine();
    chat.innerHTML = '<p class="hint">Demo reset. Press <strong>Start call</strong> to try again.</p>';
    renderCalendar();
    renderLog();
  });

  /* ---------- wiring ---------- */
  callBtn.addEventListener("click", () => (call ? endCall("You ended the call.") : startCall()));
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

  renderCalendar();
  renderLog();
})();
