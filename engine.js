/*
 * Receptionist engine: pure logic, no DOM. Runs in the browser and in Node (for tests).
 * FAQ answers, appointment booking (slot filling with phone + reminder consent),
 * cancel, callback requests, human transfer, staff notifications and a reminder outbox.
 */
(function (root) {
  "use strict";

  const CONFIG = {
    business: "Bright Smile Dental",
    agent: "Ava",
    phone: "(555) 010-2030",
    address: "42 Market Street, Springfield",
    staff: { doctor: "Dr. Lee", phone: "+1 555 010 9999", email: "frontdesk@brightsmile.example" },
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
    emergency: /\b(emergency|urgent|swollen|swelling|bleeding|knocked out|broken tooth|toothache|tooth ache|severe pain|in pain|hurts|hurting|aching|sore tooth|painful|pain in|have pain|broke (my|a) tooth)\b/,
    human: /\b(human|real person|receptionist|manager|representative|operator|transfer me|front desk)\b|(speak|talk) (to|with) (a |an |the )?(person|someone|dentist|doctor|human|staff|team)/,
    callback: /\b(call me back|call back|callback|ring me back|phone me back)\b/,
    cancel: /\b(cancel|reschedule|call off)\b/,
    book: /\b(book|booking|appointment|appointments|schedule|reserve|availability|available|openings|slots?)\b|\b(i (want|need|would like|d like)|can i (get|have|see)|looking for)\b/,
    abort: /\b(never ?mind|forget it|stop|cancel that|start over)\b/,
    thanks: /\b(thanks|thank you|cheers|appreciate)\b/,
    bye: /\b(bye|goodbye|that'?s all|that is all|nothing else|no thanks|no thank you)\b/,
    yes: /\b(yes|yeah|yep|sure|please|ok|okay|correct|right|go ahead)\b/,
    no: /\b(no|nope|nah)\b/,
  };

  const WORD_DIGITS = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };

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
  const iso = (d) => (d ? new Date(d).toISOString() : null);
  const dt = (s) => (s ? new Date(s) : null);

  const NOT_NAMES = new Set(["looking", "calling", "trying", "wondering", "hoping", "interested", "not", "just", "here", "fine", "good", "ok", "okay", "available", "free", "ready", "sure", "wanting", "needing", "going", "thinking", "also", "still"]);

  /** Phone number from typed digits or spoken digits ("five five five one two..."). Returns a display string or null. */
  function parsePhone(raw) {
    const words = String(raw || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/);
    let digits = "";
    for (const w of words) {
      if (/^\d+$/.test(w)) digits += w;
      else if (WORD_DIGITS[w] !== undefined) digits += WORD_DIGITS[w];
    }
    if (digits.length < 7 || digits.length > 15) return null;
    if (digits.length === 10 && digits[0] !== "0" && !String(raw).includes("+")) return "(" + digits.slice(0, 3) + ") " + digits.slice(3, 6) + "-" + digits.slice(6);
    const plus = /\+|\bplus\b/i.test(String(raw));
    return (plus ? "+" : "") + digits;
  }
  /** Email from typed text or speech ("sara dot khan at gmail dot com"). */
  function parseEmail(raw) {
    const re = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/;
    const t = String(raw || "").toLowerCase().replace(/\s+at\s+/g, "@").replace(/\s+dot\s+/g, ".");
    // try the text as said first; only then collapse spaces (for letters spelled out one by one)
    const m = t.match(re) || t.replace(/\s+/g, "").match(re);
    return m ? m[0] : null;
  }

  /* ---------- engine ---------- */
  function createEngine(opts) {
    opts = opts || {};
    const nowFn = opts.now || (() => new Date());
    const booked = {}; // dayKey -> { minutes: name }
    const records = {}; // "dayKey|minutes" -> booking record
    const inbox = []; // staff notifications
    let nextId = 1;
    const s = { booking: null, callback: null, pending: null, misses: 0, last: null };

    /* ----- availability ----- */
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

    /* ----- staff notifications ----- */
    function notify(level, title, detail, via) {
      inbox.push({ id: nextId++, at: nowFn(), level, title, detail, via: via || ["Dashboard"] });
    }

    /* ----- reminders ----- */
    function channelsFor(rec) {
      const ch = [];
      if (rec.consent && rec.phone) ch.push("SMS");
      if (rec.email) ch.push("Email");
      return ch;
    }
    function msgText(rec, kind) {
      const base = CONFIG.business + ", " + CONFIG.address;
      if (kind === "Confirmation") return "Hi " + rec.name.split(" ")[0] + ", your " + rec.label + " is booked for " + rec.dateLabel + " at " + rec.timeLabel + " at " + base + ". Reply C to confirm or R to reschedule.";
      if (kind === "24-hour reminder") return "Reminder: your " + rec.label + " is tomorrow at " + rec.timeLabel + " at " + base + ". Reply C to confirm or R to reschedule.";
      if (kind === "2-hour reminder") return "See you soon: your " + rec.label + " is today at " + rec.timeLabel + " at " + base + ". Reply R if you cannot make it.";
      return "Hi " + rec.name.split(" ")[0] + ", your " + rec.label + " on " + rec.dateLabel + " at " + rec.timeLabel + " has been cancelled. Call " + CONFIG.phone + " to book a new time.";
    }
    function addMsg(rec, kind, channel, at, sent) {
      rec.msgs.push({
        id: "m" + nextId++,
        kind,
        channel,
        to: channel === "SMS" ? rec.phone : rec.email,
        at,
        sentAt: sent ? nowFn() : null,
        text: msgText(rec, kind),
      });
    }
    function buildMessages(rec) {
      const now = nowFn();
      const when = new Date(rec.date.getFullYear(), rec.date.getMonth(), rec.date.getDate(), 0, rec.time);
      channelsFor(rec).forEach((ch) => {
        addMsg(rec, "Confirmation", ch, now, true);
        [["24-hour reminder", 24], ["2-hour reminder", 2]].forEach(([kind, hrs]) => {
          const at = new Date(when.getTime() - hrs * 3600 * 1000);
          if (at > now) addMsg(rec, kind, ch, at, false); // skip reminders that would already be in the past
        });
      });
    }
    function msgStatus(rec, m) {
      if (m.sentAt) return "sent";
      if (rec.cancelled) return "cancelled";
      return m.at <= nowFn() ? "due" : "scheduled";
    }

    function makeRecord(b) {
      const key = dayKey(b.date);
      const rec = {
        id: "b" + nextId++,
        key,
        time: b.time,
        service: b.service,
        label: CONFIG.services[b.service].label,
        date: b.date,
        dateLabel: longDay(b.date),
        timeLabel: fmtTime(b.time),
        name: b.name,
        phone: b.phone,
        consent: !!b.consent,
        email: b.email || "",
        createdAt: nowFn(),
        cancelled: false,
        msgs: [],
      };
      records[key + "|" + b.time] = rec;
      booked[key] = booked[key] || {};
      booked[key][b.time] = b.name;
      buildMessages(rec);
      notify("success", "New booking: " + rec.name, rec.label + " · " + rec.dateLabel + " " + rec.timeLabel + " · " + rec.phone + (rec.email ? " · " + rec.email : "") + (rec.consent || rec.email ? "" : " · NO REMINDER CHANNEL (patient declined)"), ["Dashboard", "Email to front desk", "Google Calendar event"]);
      return rec;
    }
    function cancelRecord(key, m, how) {
      const rec = records[key + "|" + m];
      if (!(booked[key] && booked[key][m])) return null;
      const name = booked[key][m];
      delete booked[key][m];
      if (s.last && s.last.key === key && s.last.time === m) s.last = null;
      if (rec) {
        rec.cancelled = true;
        channelsFor(rec).forEach((ch) => addMsg(rec, "Cancellation notice", ch, nowFn(), true));
        notify("warn", "Cancelled: " + rec.name, rec.label + " · " + rec.dateLabel + " " + rec.timeLabel + " (" + how + "). The slot is free again.", ["Dashboard", "Email to front desk", "Google Calendar update"]);
      }
      return { name, label: rec ? rec.label : "appointment", dateLabel: rec ? rec.dateLabel : "", timeLabel: rec ? rec.timeLabel : fmtTime(m) };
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
      const m = text.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thur|thu|fri|sat)\b/);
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
    const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
    // "17", "17th", "the 17th", "17 dec", "dec 17", "17th of december" -> the next matching date within 60 days
    function parseDateNum(text, expectBare) {
      let day = null, mon = null, m;
      if ((m = text.match(new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? " + MONTH_RE + "\\b")))) { day = +m[1]; mon = m[2]; }
      else if ((m = text.match(new RegExp("\\b" + MONTH_RE + " (\\d{1,2})(?:st|nd|rd|th)?\\b")))) { mon = m[1]; day = +m[2]; }
      else if ((m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/))) day = +m[1];
      else if (expectBare && (m = text.match(/^\D*(\d{1,2})\D*$/))) day = +m[1];
      if (!day || day < 1 || day > 31) return null;
      const mi = mon ? MONTHS.findIndex((x) => x.toLowerCase() === mon.slice(0, 3)) : -1;
      for (let i = 0; i < 60; i++) {
        const d = addDays(nowFn(), i);
        if (d.getDate() === day && (mi < 0 || d.getMonth() === mi)) return d;
      }
      return null;
    }
    const WORD_HOURS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
    function parseSpokenTime(text) {
      const m = text.match(/\b(?:(half past|quarter past|quarter to) )?(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: o'?clock)?(?: (thirty|fifteen))?(?: (am|pm))?\b/);
      if (!m) return null;
      let h = WORD_HOURS[m[2]];
      const min = m[1] === "half past" ? 30 : m[1] === "quarter past" ? 15 : m[1] === "quarter to" ? -15 : m[3] === "thirty" ? 30 : m[3] === "fifteen" ? 15 : 0;
      if (m[4] === "pm" && h < 12) h += 12;
      else if (m[4] === "am" && h === 12) h = 0;
      else if (!m[4] && h < 8) h += 12; // "two" means 2 pm at a dental office
      return h * 60 + min;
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
        if (!m) return expectBare ? parseSpokenTime(text) : null;
        h = +m[1];
        min = 0;
      }
      if (h > 23 || min > 59) return null;
      if (h < 8) h += 12; // "3" means 3 pm at a dental office
      return h * 60 + min;
    }
    function parseName(raw, expecting, parsedOther) {
      const m = raw.match(/\b(?:my name is|name'?s|name is|i am|i'm|im|this is|it'?s|call me(?! back))\s+([A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)?)/i);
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

    /* ----- common questions, answered both in and out of a booking ----- */
    function faq(text) {
      if (/\bare you (a |an )?(real )?(robot|bot|machine|computer|ai|human|real)\b|\bam i (talking|speaking) (to|with) (a |an )?(robot|bot|machine|computer|human|real person)\b/.test(text))
        return { intent: "identity", reply: "I'm a virtual receptionist, not a person. If you'd rather talk to someone, say \"talk to a person\"." };
      if (/\bwalk ?-?ins?\b|without an appointment/.test(text))
        return { intent: "walkins", reply: "Walk-ins are welcome when there's a free slot, but booking ahead guarantees your time." };
      if (/\bhow long\b|\bduration\b/.test(text)) {
        const svc = parseService(text);
        return { intent: "duration", reply: svc === "whitening" ? "Teeth whitening usually takes about an hour." : (svc ? "A " + CONFIG.services[svc].label + " usually takes about 30 minutes." : "Most visits take about 30 minutes, and whitening about an hour.") };
      }
      if (/\b(does|will|would|is)\b.*\b(hurt|painful)\b/.test(text))
        return { intent: "comfort", reply: "Most patients feel little or no discomfort, and the dentist can numb the area if needed." };
      if (/\b(your|clinic|office) (phone |contact )?number\b|\bhow (can|do) i (call|contact|reach) you\b/.test(text))
        return { intent: "phone", reply: "Our number is " + CONFIG.phone + "." };
      if (/\bwhat (can|do) you (do|help)\b|\bhow can you help\b|^help( me)?$/.test(text))
        return { intent: "help", reply: "I can book, move or cancel appointments, take a callback request, and answer questions about services, prices, hours and location." };
      if (RE.price.test(text)) return { intent: "prices", reply: priceAnswer(text) };
      if (RE.hours.test(text) && !/\b(book|appointment)\b/.test(text)) return { intent: "hours", reply: hoursAnswer() };
      if (RE.location.test(text)) return { intent: "location", reply: "We're at " + CONFIG.address + ", with free parking behind the building." };
      if (RE.insurance.test(text)) return { intent: "insurance", reply: "We accept most major dental insurance plans, plus card and cash. Bring your insurance card to your visit." };
      return null;
    }
    const UNLISTED = /\b(root canal|extraction|pull (a|my) tooth|tooth removed|wisdom (tooth|teeth)|implants?|crowns?|dentures?|veneers?)\b/;
    const unlisted = (text) => {
      const m = text.match(UNLISTED);
      return m ? "I can't book " + m[0] + " directly, but the dentist can assess it at a check-up." : null;
    };
    const partOfDay = (text) => (text.match(/\b(morning|afternoon|evening)\b/) || [])[1] || null;

    /* ----- booking flow ----- */
    function fill(raw, text, b) {
      let parsedOther = false;
      const svc = parseService(text);
      if (svc) {
        if (b.service && b.service !== svc) b.issue = "Sure, changed to " + CONFIG.services[svc].label + ".";
        b.service = svc;
        parsedOther = true;
      }
      const d = parseDay(text) || parseDateNum(text, b.expect === "day");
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
      const part = partOfDay(text);
      if (part && t === null) {
        b.part = part;
        parsedOther = true;
        if (b.expect === "phone" || b.expect === "consent" || b.expect === "email") b.part = null;
      }
      if (b.expect === "service" && !svc && unlisted(text)) b.issue = unlisted(text);
      const name = parseName(raw, b.expect === "name", parsedOther);
      if (name) b.name = name;

      if (b.expect === "phone") {
        const ph = parsePhone(raw);
        if (ph) b.phone = ph;
        else b.issue = "Sorry, I couldn't catch a full phone number. Please say it digit by digit, with the area code.";
      } else if (!b.phone && b.name) {
        const ph = parsePhone(raw);
        if (ph) b.phone = ph;
      }
      if (b.expect === "consent") {
        if (RE.yes.test(text) && !RE.no.test(text)) b.consent = true;
        else if (RE.no.test(text)) b.consent = false;
        else b.issue = "Sorry, was that a yes or a no?";
      }
      if (b.expect === "email") {
        const em = parseEmail(raw);
        if (em) b.email = em;
        else if (RE.no.test(text) || /\b(skip|none|nothing)\b/.test(text)) b.email = null;
        else b.issue = "I didn't catch a valid email address. Please say it again, or say no to skip.";
      }

      // the caller answered the last question with something we could not use: say so instead of repeating silently
      const got = { service: b.service, day: b.date, time: b.time !== null, name: b.name };
      if (b.expect in got && !got[b.expect] && !parsedOther && !b.issue) b.issue = "Sorry, I didn't catch that.";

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
    function suggest(date, part) {
      let f = freeSlots(date);
      if (part) f = f.filter((m) => (part === "morning" ? m < 12 * 60 : part === "afternoon" ? m >= 12 * 60 : m >= 16 * 60));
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
        let sug = suggest(b.date, b.part);
        let note = "";
        if (b.part && !sug.length && suggest(b.date).length) {
          note = "I have nothing free in the " + b.part + " that day. ";
          sug = suggest(b.date);
        }
        b.part = null;
        if (!sug.length) {
          b.date = null;
          b.expect = "day";
          return issue + "That day is fully booked. Which other day would you like?";
        }
        return issue + note + "What time on " + longDay(b.date) + "? I have " + joinList(sug) + ".";
      }
      if (!b.name) {
        b.expect = "name";
        return issue + "Got it. May I have your name for the booking?";
      }
      if (!b.phone) {
        b.expect = "phone";
        return issue + "Thanks, " + b.name.split(" ")[0] + ". What's the best mobile number to reach you on? I'll use it for your confirmation and reminder.";
      }
      if (b.consent === null) {
        b.expect = "consent";
        return issue + "Is it okay if we text " + b.phone + " with a confirmation and a reminder before your visit? You can say yes or no.";
      }
      if (b.email === undefined) {
        b.expect = "email";
        return issue + "Would you like them by email too? Say your email address, or say no. This is a demo, so a real address is sent to its developer, who may contact you.";
      }
      // complete: book it
      const rec = makeRecord(b);
      const done = { id: rec.id, service: rec.service, label: rec.label, date: rec.date, dateLabel: rec.dateLabel, time: rec.time, timeLabel: rec.timeLabel, name: rec.name, phone: rec.phone, email: rec.email, consent: rec.consent };
      s.last = { key: rec.key, time: rec.time, info: done };
      s.booking = null;
      events.push({ type: "booked", booking: done });
      const ch = channelsFor(rec);
      const how = ch.length ? "I'm sending your confirmation by " + ch.join(" and ").toLowerCase() + " now, and a reminder before your visit." : "I won't send any reminders, as you asked, so please note the time.";
      return "You're booked, " + rec.name + ": " + rec.label + " on " + rec.dateLabel + " at " + rec.timeLabel + ". " + how + " Is there anything else I can help with?";
    }

    /* ----- callback flow ----- */
    function callbackStep(raw, text, c, events) {
      const issue = c.issue ? c.issue + " " : "";
      c.issue = null;
      const name = parseName(raw, c.expect === "name", false);
      if (name) c.name = name;
      if (c.expect === "phone" || (c.name && !c.phone)) {
        const ph = parsePhone(raw);
        if (ph) c.phone = ph;
        else if (c.expect === "phone") c.issue = "Sorry, I couldn't catch a full number. Please say it digit by digit.";
      }
      if (c.issue) {
        const i = c.issue + " ";
        c.issue = null;
        return i + "What number should the front desk call?";
      }
      if (!c.name) {
        c.expect = "name";
        return issue + "Of course. May I have your name?";
      }
      if (!c.phone) {
        c.expect = "phone";
        return issue + "Thanks, " + c.name.split(" ")[0] + ". What number should the front desk call you back on?";
      }
      notify("warn", "Callback requested: " + c.name, c.phone + ". Call back during opening hours.", ["Dashboard", "SMS to " + CONFIG.staff.doctor + "'s team", "Email to front desk"]);
      s.callback = null;
      events.push({ type: "callback", name: c.name, phone: c.phone });
      return "Done, " + c.name + ". The front desk will call you back on " + c.phone + " during opening hours. Is there anything else?";
    }

    function priceAnswer(text) {
      const svc = parseService(text);
      if (svc) return "Our " + CONFIG.services[svc].label + " is " + CONFIG.services[svc].price + ". Would you like to book it?";
      const list = Object.values(CONFIG.services).map((v) => v.label + " " + v.price);
      return "Our prices: " + joinList(list) + ". Would you like to book?";
    }
    const hoursAnswer = () => "We're open Monday to Friday, 9 am to 5 pm, and Saturday 9 am to 1 pm. We're closed on Sundays.";

    function handle(raw) {
      const text = norm(raw);
      const events = [];
      const out = (reply, intent) => {
        if (intent) events.unshift({ type: "intent", name: intent });
        return { reply, events };
      };
      if (!text) return out("Sorry, I didn't hear anything. Could you say that again?", "silence");

      // "are you a human?" is a question, not a request to be transferred
      const common = faq(text);
      if (common && common.intent === "identity") return out(common.reply + (s.booking ? " " + nextPrompt(s.booking, events) : ""), "identity");

      // human transfer always wins
      if (RE.human.test(text)) {
        const ctx = s.booking && s.booking.name ? " (caller: " + s.booking.name + (s.booking.phone ? ", " + s.booking.phone : "") + ")" : "";
        s.booking = null;
        s.callback = null;
        s.pending = null;
        notify("urgent", "Caller asked for a person", "Call transferred live to the front desk" + ctx + ".", ["Phone rings at front desk", "Dashboard"]);
        events.push({ type: "transfer" });
        return out("Of course. I'm transferring you to our front desk now. Please hold.", "transfer");
      }

      // pending yes/no (emergency or fallback transfer offer)
      if (s.pending === "transfer") {
        const wasEmergency = s.pendingEmergency;
        s.pending = null;
        s.pendingEmergency = false;
        if (RE.yes.test(text) && !RE.no.test(text)) {
          notify("urgent", wasEmergency ? "EMERGENCY: caller transferred to on-call dentist" : "Caller transferred to the front desk", "Call transferred live.", ["SMS to " + CONFIG.staff.doctor + " " + CONFIG.staff.phone, "Phone call to on-call dentist", "Dashboard"]);
          events.push({ type: "transfer" });
          return out("Connecting you to the on-call team now. Please hold.", "transfer");
        }
        if (RE.no.test(text)) return out("No problem. Is there anything else I can help with?", "decline");
      }

      // inside a callback request
      if (s.callback) {
        if (RE.abort.test(text)) {
          s.callback = null;
          return out("No problem. Anything else I can help with?", "abort");
        }
        return out(callbackStep(raw, text, s.callback, events), "callback");
      }

      // inside a booking
      if (s.booking) {
        if (RE.abort.test(text) || (RE.cancel.test(text) && !s.last)) {
          s.booking = null;
          return out("No problem, I've dropped that booking. Anything else I can help with?", "abort");
        }
        if (RE.emergency.test(text) && !(common && common.intent === "comfort")) {
          s.booking = null;
        } else {
          const expect = s.booking.expect;
          const open = expect === "service" || expect === "day" || expect === "time" || expect === "name" || /\?/.test(raw);
          // answer the question, then carry on with the booking where it was
          if (common && open && !parseDay(text) && parseTime(text, false) === null) {
            const own = common.intent === "prices" && !parseService(text) && s.booking.service;
            if (own) common.reply = "Our " + CONFIG.services[own].label + " is " + CONFIG.services[own].price + ".";
            s.booking.issue = common.reply.replace(/ Would you like[^?]*\?$/, "");
            return out(nextPrompt(s.booking, events), common.intent);
          }
          fill(raw, text, s.booking);
          return out(nextPrompt(s.booking, events), "book");
        }
      }

      if (RE.emergency.test(text) && !(common && common.intent === "comfort")) {
        s.pending = "transfer";
        s.pendingEmergency = true;
        return out("I'm sorry to hear that. For a dental emergency I can connect you to our on-call dentist right now. Shall I transfer you?", "emergency");
      }

      if (RE.callback.test(text)) {
        s.callback = { name: null, phone: null, expect: null, issue: null };
        return out(callbackStep(raw, text, s.callback, events), "callback");
      }

      const stillBooked = () => s.last && booked[s.last.key] && booked[s.last.key][s.last.time];

      // "when is my appointment?"
      if (/\b(when|what time) (is|was) my (appointment|booking|visit)\b|\b(check|confirm|remind me of) my (appointment|booking)\b|\bdo i have an? (appointment|booking)\b/.test(text)) {
        if (stillBooked()) {
          const i = s.last.info;
          return out("You're booked for a " + i.label + " on " + i.dateLabel + " at " + i.timeLabel + ", under the name " + i.name + ". Anything else?", "lookup");
        }
        return out("I can only see bookings made during this call, and I don't have one yet. Would you like to book a time?", "lookup");
      }

      // reschedule: release the old slot, keep the patient's details, ask only for a new day and time
      if (/\b(reschedule|move my (appointment|booking)|change my (appointment|booking|time))\b/.test(text)) {
        if (stillBooked()) {
          const info = s.last.info;
          cancelRecord(s.last.key, s.last.time, "patient is rescheduling");
          events.push({ type: "cancelled", booking: info });
          s.booking = { service: info.service, date: null, time: null, name: info.name, phone: info.phone, consent: info.consent, email: info.email || null, expect: null, issue: null };
          return out("Of course. I've released your " + info.dateLabel + " " + info.timeLabel + " slot. " + nextPrompt(s.booking, events), "reschedule");
        }
        s.pending = "transfer";
        return out("I can only change bookings made during this call. Would you like me to transfer you to the front desk?", "cancel");
      }

      if (RE.cancel.test(text)) {
        if (s.last && booked[s.last.key] && booked[s.last.key][s.last.time]) {
          const info = s.last.info;
          cancelRecord(s.last.key, s.last.time, "by phone");
          events.push({ type: "cancelled", booking: info });
          return out("Done. I've cancelled your " + info.label + " on " + info.dateLabel + " at " + info.timeLabel + ". Would you like to book a new time?", "cancel");
        }
        s.pending = "transfer";
        return out("I can only change bookings made during this call. Would you like me to transfer you to the front desk?", "cancel");
      }

      const svc = parseService(text);
      const fresh = (service) => ({ service, date: null, time: null, name: null, phone: null, consent: null, email: undefined, expect: null, issue: null });

      // "yes" after offering a check-up for a treatment we can't book directly
      if (s.pending === "checkup") {
        s.pending = null;
        if (RE.yes.test(text) && !RE.no.test(text)) {
          s.booking = fresh("checkup");
          fill(raw, text, s.booking);
          return out(nextPrompt(s.booking, events), "book");
        }
        if (RE.no.test(text)) return out("No problem. Is there anything else I can help with?", "decline");
      }
      if (!svc && unlisted(text)) {
        s.pending = "checkup";
        return out(unlisted(text) + " Would you like to book one?", "services");
      }

      if (common) return out(common.reply + (common.intent === "hours" ? " Would you like to book an appointment?" : ""), common.intent);

      if (RE.book.test(text) || svc || parseDay(text) || parseTime(text, false) !== null) {
        s.booking = fresh(null);
        fill(raw, text, s.booking);
        return out(nextPrompt(s.booking, events), "book");
      }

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
      return out("Sorry, I didn't catch that. I can book appointments, take a callback request, and answer questions about hours, prices, location and insurance.", "fallback");
    }

    // a new phone call must not continue the last caller's half-finished booking or question
    function newCall() {
      s.booking = s.callback = s.pending = null;
      s.pendingEmergency = false;
      s.misses = 0;
    }

    // cancel a booking straight from the calendar
    function cancelSlot(date, m) {
      return cancelRecord(dayKey(date), m, "from the calendar");
    }

    /* ----- views for the clinic dashboard ----- */
    const bookings = () =>
      Object.values(records)
        .slice()
        .sort((a, b) => a.date - b.date || a.time - b.time)
        .map((r) => ({ id: r.id, name: r.name, phone: r.phone, email: r.email, consent: r.consent, label: r.label, dateLabel: r.dateLabel, timeLabel: r.timeLabel, date: r.date, time: r.time, createdAt: r.createdAt, status: r.cancelled ? "cancelled" : "booked", reminderChannels: channelsFor(r) }));
    function outbox() {
      const rows = [];
      Object.values(records).forEach((r) =>
        r.msgs.forEach((m) => rows.push({ id: m.id, patient: r.name, kind: m.kind, channel: m.channel, to: m.to, at: m.at, sentAt: m.sentAt, status: msgStatus(r, m), text: m.text }))
      );
      return rows.sort((a, b) => a.at - b.at);
    }
    function markSent(id) {
      for (const r of Object.values(records)) {
        const m = r.msgs.find((x) => x.id === id);
        if (m && !m.sentAt && !r.cancelled) {
          m.sentAt = nowFn();
          notify("info", m.kind + " sent to " + r.name, m.channel + " to " + m.to + " (simulated send)", ["Dashboard"]);
          return true;
        }
      }
      return false;
    }

    /* ----- save / load (so the demo survives a page reload) ----- */
    function exportState() {
      return JSON.stringify({
        v: 1,
        nextId,
        inbox: inbox.map((n) => ({ ...n, at: iso(n.at) })),
        records: Object.values(records).map((r) => ({ ...r, date: iso(r.date), createdAt: iso(r.createdAt), msgs: r.msgs.map((m) => ({ ...m, at: iso(m.at), sentAt: iso(m.sentAt) })) })),
      });
    }
    function importState(json) {
      try {
        const d = JSON.parse(json);
        if (!d || d.v !== 1) return false;
        nextId = d.nextId || 1;
        inbox.length = 0;
        d.inbox.forEach((n) => inbox.push({ ...n, at: dt(n.at) }));
        Object.keys(records).forEach((k) => delete records[k]);
        Object.keys(booked).forEach((k) => delete booked[k]);
        d.records.forEach((r) => {
          const rec = { ...r, date: dt(r.date), createdAt: dt(r.createdAt), msgs: r.msgs.map((m) => ({ ...m, at: dt(m.at), sentAt: dt(m.sentAt) })) };
          records[rec.key + "|" + rec.time] = rec;
          if (!rec.cancelled) {
            booked[rec.key] = booked[rec.key] || {};
            booked[rec.key][rec.time] = rec.name;
          }
        });
        return true;
      } catch (e) {
        return false;
      }
    }

    return {
      handle,
      newCall,
      calendar,
      cancelSlot,
      bookings,
      outbox,
      markSent,
      inbox: () => inbox.slice().reverse(),
      exportState,
      importState,
      config: CONFIG,
      state: s,
    };
  }

  const api = { createEngine, CONFIG, fmtTime, fmtDay, parsePhone, parseEmail };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Receptionist = api;
})(typeof window !== "undefined" ? window : globalThis);
