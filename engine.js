/*
 * Receptionist engine: pure logic, no DOM. Runs in the browser and in Node (for tests).
 * Handles FAQ answers, appointment booking (slot filling), cancel, and human transfer.
 */
(function (root) {
  "use strict";

  const CONFIG = {
    business: "Bright Smile Dental",
    agent: "Ava",
    phone: "(555) 010-2030",
    address: "42 Market Street, Springfield",
    // open/close hour per weekday (0 = Sunday). null = closed.
    hours: { 0: null, 1: [9, 17], 2: [9, 17], 3: [9, 17], 4: [9, 17], 5: [9, 17], 6: [9, 13] },
    services: {
      cleaning: { label: "teeth cleaning", price: "$80", re: /\b(clean|cleaning|scale|polish|hygien\w*)\b/ },
      checkup: { label: "check-up and exam", price: "$60", re: /\b(check ?-?up|exam|examination|consult\w*)\b/ },
      whitening: { label: "teeth whitening", price: "$199", re: /\b(whiten\w*|bleach\w*)\b/ },
      filling: { label: "filling", price: "from $120", re: /\b(filling|fillings|cavity|cavities)\b/ },
      braces: { label: "braces consultation", price: "free", re: /\b(braces|aligners?|invisalign|straighten\w*)\b/ },
    },
  };

  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const RE = {
    greeting: /\b(hi|hello|hey|good (morning|afternoon|evening))\b/,
    hours: /\b(hours?|opening|open|close|closing|closed|when are you)\b/,
    location: /\b(where|address|location|directions?|parking|find you)\b/,
    price: /\b(price|prices|pricing|cost|costs|how much|fee|fees|charge|charges)\b/,
    services: /\b(services?|what do you (do|offer)|treatments?)\b/,
    insurance: /\b(insurance|insured|coverage|covered|payment|pay|credit card|cash)\b/,
    emergency: /\b(emergency|urgent|swollen|swelling|bleeding|knocked out|broken tooth|toothache|tooth ache|severe pain|in pain)\b/,
    human: /\b(human|real person|receptionist|manager|representative|operator|transfer me|front desk)\b|(speak|talk) (to|with) (a |an |the )?(person|someone|dentist|doctor|human|staff|team)/,
    cancel: /\b(cancel|reschedule|call off)\b/,
    book: /\b(book|booking|appointment|appointments|schedule|reserve|availability|available|openings|slots?)\b|\b(i (want|need|would like|d like)|can i (get|have|see)|looking for)\b/,
    abort: /\b(never ?mind|forget it|stop|cancel that|start over)\b/,
    thanks: /\b(thanks|thank you|cheers|appreciate)\b/,
    bye: /\b(bye|goodbye|that'?s all|that is all|nothing else|no thanks|no thank you)\b/,
    yes: /\b(yes|yeah|yep|sure|please|ok|okay|correct|right|go ahead)\b/,
    no: /\b(no|nope|nah)\b/,
  };

  /* ---------- small helpers ---------- */
  function norm(t) {
    return String(t || "")
      .toLowerCase()
      .replace(/a\.m\./g, "am")
      .replace(/p\.m\./g, "pm")
      .replace(/[^a-z0-9:'\-\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  function addDays(d, n) {
    const x = startOfDay(d);
    x.setDate(x.getDate() + n);
    return x;
  }
  const dayKey = (d) => d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  function fmtTime(m) {
    let h = Math.floor(m / 60);
    const mm = m % 60;
    const ap = h >= 12 ? "pm" : "am";
    h = h % 12 || 12;
    return h + ":" + String(mm).padStart(2, "0") + " " + ap;
  }
  const fmtDay = (d) => DAY_NAMES[d.getDay()].slice(0, 3) + " " + d.getDate() + " " + MONTHS[d.getMonth()];
  const longDay = (d) => DAY_NAMES[d.getDay()] + " " + d.getDate() + " " + MONTHS[d.getMonth()];
  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  const cap = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const joinList = (arr) => (arr.length <= 1 ? arr.join("") : arr.slice(0, -1).join(", ") + " or " + arr[arr.length - 1]);

  const NOT_NAMES = new Set(["looking", "calling", "trying", "wondering", "hoping", "interested", "not", "just", "here", "fine", "good", "ok", "okay", "available", "free", "ready", "sure", "wanting", "needing", "going", "thinking", "also", "still"]);

  /* ---------- engine ---------- */
  function createEngine(opts) {
    opts = opts || {};
    const nowFn = opts.now || (() => new Date());
    const booked = {}; // dayKey -> { minutes: name }
    const s = { booking: null, pending: null, misses: 0, last: null };

    const slotsFor = (date) => {
      const h = CONFIG.hours[date.getDay()];
      if (!h) return [];
      const out = [];
      for (let m = h[0] * 60; m <= h[1] * 60 - 30; m += 30) out.push(m);
      return out;
    };
    const baseBusy = (date, m) => hash(dayKey(date) + ":" + m) % 100 < 35;
    function slotStatus(date, m) {
      if (!slotsFor(date).includes(m)) return "closed";
      const now = nowFn();
      if (dayKey(date) === dayKey(now) && m <= now.getHours() * 60 + now.getMinutes()) return "past";
      const mine = booked[dayKey(date)] && booked[dayKey(date)][m];
      if (mine) return "yours";
      return baseBusy(date, m) ? "busy" : "free";
    }
    const freeSlots = (date) => slotsFor(date).filter((m) => slotStatus(date, m) === "free");
    function openDays(n) {
      const out = [];
      for (let i = 0; out.length < n && i < 30; i++) {
        const d = addDays(nowFn(), i);
        if (CONFIG.hours[d.getDay()]) out.push(d);
      }
      return out;
    }
    // open days that still have at least one slot left (skips today once the clinic has closed)
    function bookableDays(n) {
      return openDays(10)
        .filter((d) => slotsFor(d).some((m) => slotStatus(d, m) !== "past"))
        .slice(0, n);
    }
    function calendar(n) {
      return bookableDays(n || 3).map((d) => ({
        date: d,
        label: fmtDay(d),
        slots: slotsFor(d).map((m) => ({
          minutes: m,
          label: fmtTime(m),
          status: slotStatus(d, m),
          name: booked[dayKey(d)] && booked[dayKey(d)][m],
        })),
      }));
    }

    /* ----- parsing ----- */
    function parseService(text) {
      for (const k in CONFIG.services) if (CONFIG.services[k].re.test(text)) return k;
      return null;
    }
    function parseDay(text) {
      const now = nowFn();
      if (/\btoday\b/.test(text)) return startOfDay(now);
      if (/\btomorrow\b/.test(text)) return addDays(now, 1);
      const m = text.match(/\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*\b/);
      if (m) {
        const idx = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(m[1].slice(0, 3));
        if (idx >= 0) {
          for (let i = 0; i < 14; i++) {
            const d = addDays(now, i);
            if (d.getDay() === idx) return d;
          }
        }
      }
      return null;
    }
    function parseTime(text, expectBare) {
      if (/\b(noon|midday)\b/.test(text)) return 12 * 60;
      let m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
      let h, min, ap;
      if (m) {
        h = +m[1];
        min = m[2] ? +m[2] : 0;
        ap = m[3];
        if (h < 1 || h > 12) return null;
        if (ap === "pm" && h < 12) h += 12;
        if (ap === "am" && h === 12) h = 0;
        return h * 60 + min;
      }
      m = text.match(/\b(\d{1,2}):(\d{2})\b/);
      if (m) {
        h = +m[1];
        min = +m[2];
      } else {
        m = text.match(/\bat (\d{1,2})\b/) || (expectBare ? text.match(/^\D*(\d{1,2})\D*$/) : null);
        if (!m) return null;
        h = +m[1];
        min = 0;
      }
      if (h > 23 || min > 59) return null;
      if (h < 8) h += 12; // "3" means 3 pm at a dental office
      return h * 60 + min;
    }
    function parseName(raw, expecting, parsedOther) {
      const m = raw.match(/\b(?:my name is|name'?s|name is|i am|i'm|im|this is|it'?s|call me)\s+([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)?)/i);
      if (m) {
        const words = m[1].split(/\s+/).filter((w) => !NOT_NAMES.has(w.toLowerCase()));
        if (words.length && !NOT_NAMES.has(m[1].split(/\s+/)[0].toLowerCase())) return cap(words.join(" ").toLowerCase());
      }
      if (expecting && !parsedOther && !/\d/.test(raw)) {
        const words = raw.replace(/[^A-Za-z'\-\s]/g, " ").trim().split(/\s+/).filter(Boolean);
        if (words.length >= 1 && words.length <= 3 && !words.some((w) => NOT_NAMES.has(w.toLowerCase()))) return cap(words.join(" ").toLowerCase());
      }
      return null;
    }

    /* ----- booking flow ----- */
    function fill(raw, text, b) {
      let parsedOther = false;
      const svc = parseService(text);
      if (svc) {
        b.service = svc;
        parsedOther = true;
      }
      const d = parseDay(text);
      if (d) {
        parsedOther = true;
        if (!CONFIG.hours[d.getDay()]) {
          b.issue = "We're closed on " + DAY_NAMES[d.getDay()] + "s.";
          b.date = null;
        } else b.date = d;
      }
      const t = parseTime(text, b.expect === "time");
      if (t !== null) {
        parsedOther = true;
        b.time = Math.round(t / 30) * 30;
      }
      const name = parseName(raw, b.expect === "name", parsedOther);
      if (name) b.name = name;
      // validate time against the chosen day
      if (b.date && b.time !== null) {
        const st = slotStatus(b.date, b.time);
        if (st !== "free") {
          const why = st === "closed" ? "We're not open at " + fmtTime(b.time) + " on " + DAY_NAMES[b.date.getDay()] + "s." : st === "past" ? fmtTime(b.time) + " has already passed today." : fmtTime(b.time) + " is already taken on " + longDay(b.date) + ".";
          b.issue = (b.issue ? b.issue + " " : "") + why;
          b.time = null;
        }
      }
    }
    function suggest(date) {
      const f = freeSlots(date);
      if (!f.length) return [];
      const pick = [f[0], f[Math.floor(f.length / 2)], f[f.length - 1]];
      return [...new Set(pick)].map(fmtTime);
    }
    function nextPrompt(b, events) {
      const issue = b.issue ? b.issue + " " : "";
      b.issue = null;
      if (!b.service) {
        b.expect = "service";
        return issue + "Sure, I can book that. Which service do you need: cleaning, check-up, whitening, filling or a braces consultation?";
      }
      if (!b.date) {
        b.expect = "day";
        const days = bookableDays(3).map(fmtDay);
        return issue + "Which day suits you? I have openings on " + joinList(days) + ", or tell me another day.";
      }
      if (b.time === null) {
        b.expect = "time";
        const sug = suggest(b.date);
        if (!sug.length) {
          b.date = null;
          b.expect = "day";
          return issue + "That day is fully booked. Which other day would you like?";
        }
        return issue + "What time on " + longDay(b.date) + "? I have " + joinList(sug) + ".";
      }
      if (!b.name) {
        b.expect = "name";
        return issue + "Got it. May I have your name for the booking?";
      }
      // complete: book it
      const key = dayKey(b.date);
      booked[key] = booked[key] || {};
      booked[key][b.time] = b.name;
      const done = { service: b.service, label: CONFIG.services[b.service].label, date: b.date, dateLabel: longDay(b.date), time: b.time, timeLabel: fmtTime(b.time), name: b.name };
      s.last = { key, time: b.time, info: done };
      s.booking = null;
      events.push({ type: "booked", booking: done });
      return "You're booked, " + b.name + ": " + done.label + " on " + done.dateLabel + " at " + done.timeLabel + ". We'll send a reminder the day before. Is there anything else I can help with?";
    }

    function priceAnswer(text) {
      const svc = parseService(text);
      if (svc) return "Our " + CONFIG.services[svc].label + " is " + CONFIG.services[svc].price + ". Would you like to book it?";
      const list = Object.values(CONFIG.services).map((v) => v.label + " " + v.price);
      return "Our prices: " + joinList(list) + ". Would you like to book?";
    }
    function hoursAnswer() {
      return "We're open Monday to Friday, 9 am to 5 pm, and Saturday 9 am to 1 pm. We're closed on Sundays.";
    }

    function handle(raw) {
      const text = norm(raw);
      const events = [];
      const out = (reply, intent) => {
        if (intent) events.unshift({ type: "intent", name: intent });
        return { reply, events };
      };
      if (!text) return out("Sorry, I didn't hear anything. Could you say that again?", "silence");

      // human transfer always wins
      if (RE.human.test(text)) {
        s.booking = null;
        s.pending = null;
        events.push({ type: "transfer" });
        return out("Of course. I'm transferring you to our front desk now. Please hold.", "transfer");
      }

      // pending yes/no (emergency or fallback transfer offer)
      if (s.pending === "transfer") {
        s.pending = null;
        if (RE.yes.test(text) && !RE.no.test(text)) {
          events.push({ type: "transfer" });
          return out("Connecting you to the on-call team now. Please hold.", "transfer");
        }
        if (RE.no.test(text)) return out("No problem. Is there anything else I can help with?", "decline");
      }

      // inside a booking
      if (s.booking) {
        if (RE.abort.test(text) || (RE.cancel.test(text) && !s.last)) {
          s.booking = null;
          return out("No problem, I've dropped that booking. Anything else I can help with?", "abort");
        }
        fill(raw, text, s.booking);
        return out(nextPrompt(s.booking, events), "book");
      }

      if (RE.emergency.test(text)) {
        s.pending = "transfer";
        return out("I'm sorry to hear that. For a dental emergency I can connect you to our on-call dentist right now. Shall I transfer you?", "emergency");
      }

      if (RE.cancel.test(text)) {
        if (s.last && booked[s.last.key] && booked[s.last.key][s.last.time]) {
          const info = s.last.info;
          delete booked[s.last.key][s.last.time];
          s.last = null;
          events.push({ type: "cancelled", booking: info });
          return out("Done. I've cancelled your " + info.label + " on " + info.dateLabel + " at " + info.timeLabel + ". Would you like to book a new time?", "cancel");
        }
        s.pending = "transfer";
        return out("I can only change bookings made during this call. Would you like me to transfer you to the front desk?", "cancel");
      }

      if (RE.price.test(text)) return out(priceAnswer(text), "prices");

      const svc = parseService(text);
      if (RE.book.test(text) || svc || parseDay(text) || parseTime(text, false) !== null) {
        s.booking = { service: null, date: null, time: null, name: null, expect: null, issue: null };
        fill(raw, text, s.booking);
        return out(nextPrompt(s.booking, events), "book");
      }

      if (RE.hours.test(text)) return out(hoursAnswer() + " Would you like to book an appointment?", "hours");
      if (RE.location.test(text)) return out("We're at " + CONFIG.address + ", with free parking behind the building.", "location");
      if (RE.insurance.test(text)) return out("We accept most major dental insurance plans, plus card and cash. Bring your insurance card to your visit.", "insurance");
      if (RE.services.test(text)) return out("We offer cleanings, check-ups, whitening, fillings and braces consultations. Would you like to book one?", "services");
      if (RE.thanks.test(text) && !RE.greeting.test(text)) return out("You're welcome! Is there anything else I can help with?", "thanks");
      if (RE.bye.test(text)) return out("Thank you for calling " + CONFIG.business + ". Have a great day. Goodbye!", "bye");
      if (RE.greeting.test(text)) return out("Hello! How can I help you today?", "greeting");

      s.misses += 1;
      if (s.misses >= 2) {
        s.pending = "transfer";
        s.misses = 0;
        return out("I'm having trouble with that one. Would you like me to transfer you to the front desk?", "fallback");
      }
      return out("Sorry, I didn't catch that. I can book appointments and answer questions about hours, prices, location and insurance.", "fallback");
    }

    // cancel a booking made in this session straight from the calendar
    function cancelSlot(date, m) {
      const k = dayKey(date);
      if (!(booked[k] && booked[k][m])) return null;
      const name = booked[k][m];
      delete booked[k][m];
      if (s.last && s.last.key === k && s.last.time === m) s.last = null;
      return { name, dateLabel: longDay(date), timeLabel: fmtTime(m) };
    }

    return { handle, calendar, cancelSlot, config: CONFIG, state: s };
  }

  const api = { createEngine, CONFIG, fmtTime, fmtDay };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Receptionist = api;
})(typeof window !== "undefined" ? window : globalThis);
