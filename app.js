(function () {
  "use strict";
  const { createEngine, CONFIG } = window.Receptionist;
  const $ = (id) => document.getElementById(id);
  const chat = $("chat"), input = $("input"), form = $("form"), callBtn = $("callBtn"), micBtn = $("mic");
  const statusEl = $("status"), voiceOut = $("voiceOut"), chips = $("chips");

  const engine = createEngine();
  let call = null; // { start, transcript, intents, outcome, booking }
  let recognition = null;
  let listening = false;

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
    root.innerHTML = "";
    engine.calendar(3).forEach((day) => {
      const col = document.createElement("div");
      col.className = "day";
      const h = document.createElement("h3");
      h.textContent = day.label;
      const slots = document.createElement("div");
      slots.className = "slots";
      day.slots.forEach((s) => {
        const d = document.createElement("div");
        d.className = "slot " + s.status;
        d.textContent = s.status === "yours" && s.name ? s.label + " " + s.name.split(" ")[0] : s.label;
        d.title = s.status === "free" ? "Free" : s.status === "yours" ? "Booked in this demo" : "Not available";
        slots.appendChild(d);
      });
      col.append(h, slots);
      root.appendChild(col);
    });
  }

  function renderLog(entries) {
    const ul = $("log");
    $("logCount").textContent = entries.length + (entries.length === 1 ? " call" : " calls");
    ul.innerHTML = "";
    if (!entries.length) {
      ul.innerHTML = '<li class="empty">Finished calls appear here with the outcome and a transcript.</li>';
      return;
    }
    entries.slice().reverse().forEach((e) => {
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
  const logEntries = [];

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
    recognition.onresult = (ev) => {
      const text = ev.results[0][0].transcript;
      say(text);
    };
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
  const fmtDur = (ms) => {
    const s = Math.max(1, Math.round(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  function botSay(text) {
    addMsg(text, "bot");
    call.transcript.push({ who: "bot", text });
    speak(text);
  }
  function startCall() {
    if (call) return;
    call = { start: Date.now(), transcript: [], intents: [], outcome: "answered", summary: null };
    callBtn.textContent = "End call";
    callBtn.classList.add("end");
    statusEl.textContent = "In call";
    statusEl.classList.add("live");
    input.disabled = false;
    chat.innerHTML = "";
    botSay("Thanks for calling " + CONFIG.business + ", this is " + CONFIG.agent + ", the virtual receptionist. How can I help you today?");
    input.focus();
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
    const when = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    logEntries.push({
      time: when,
      duration: fmtDur(Date.now() - c.start),
      summary: c.summary || (first ? first.text.slice(0, 48) : "No conversation"),
      outcome: c.outcome,
      transcript: c.transcript,
    });
    renderLog(logEntries);
    addMsg(reason || "Call ended.", "sys");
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
      botSay(res.reply);
      renderCalendar();
      if (res.events.some((e) => e.type === "transfer")) setTimeout(() => endCall("Call transferred to a human. In the real system your team's phone rings here."), 1200);
      else if (res.events.some((e) => e.type === "intent" && e.name === "bye")) setTimeout(() => endCall("Caller said goodbye. Call ended."), 1200);
    }, 350);
  }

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
  renderLog(logEntries);
})();
