const assert = require("assert");
const { createEngine, parsePhone, parseEmail } = require("../engine.js");
const NOW = () => new Date(2026, 11, 15, 8, 0); // Tue 15 Dec 2026, 08:00

function convo(lines) {
  const e = createEngine({ now: NOW });
  const out = lines.map((l) => ({ say: l, ...e.handle(l) }));
  return { e, out };
}
const last = (o) => o[o.length - 1];
const booked = (r) => r.events.find((x) => x.type === "booked");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

// book a cleaning tomorrow at `when`, answering every question the agent asks
function book(e, when, who) {
  who = Object.assign({ name: "Ana Ruiz", phone: "555 123 4567", consent: "yes", email: "no" }, who || {});
  e.handle("book a cleaning tomorrow at " + when);
  e.handle(who.name);
  e.handle(who.phone);
  e.handle(who.consent);
  return e.handle(who.email);
}
const freeTomorrow = (e, re) => e.calendar(3)[1].slots.find((s) => s.status === "free" && (!re || re.test(s.label)));
const when = (slot) => slot.label.replace(" ", "");

t("greeting + hours + location", () => {
  const { out } = convo(["hello", "what are your opening hours?", "where are you?"]);
  assert(/How can I help/.test(out[0].reply));
  assert(/Monday to Friday/.test(out[1].reply));
  assert(/42 Market Street/.test(out[2].reply));
});

t("prices: specific and general", () => {
  const { out } = convo(["how much is whitening?", "what are your prices"]);
  assert(/\$199/.test(out[0].reply));
  assert(/cleaning \$80/.test(out[1].reply));
});

t("phone and email parsing, typed and spoken", () => {
  assert.strictEqual(parsePhone("555 123 4567"), "(555) 123-4567");
  assert.strictEqual(parsePhone("five five five one two three four five six seven"), "(555) 123-4567");
  assert.strictEqual(parsePhone("my number is 555-123-4567."), "(555) 123-4567");
  assert.strictEqual(parsePhone("12345"), null);
  assert.strictEqual(parseEmail("sara dot khan at gmail dot com"), "sara.khan@gmail.com");
  assert.strictEqual(parseEmail("it's Sara.Khan@Gmail.com"), "sara.khan@gmail.com");
  assert.strictEqual(parseEmail("no thanks"), null);
});

t("full booking asks for name, phone, SMS consent and email", () => {
  const { out, e } = convo(["I'd like to book an appointment", "a cleaning", "tomorrow", "10am", "Sara Khan"]);
  assert(/mobile number/.test(last(out).reply), last(out).reply);
  assert(!booked(last(out)), "must not book before the phone number");
  const r1 = e.handle("555 123 4567");
  assert(/okay if we text/.test(r1.reply), r1.reply);
  const r2 = e.handle("yes");
  assert(/email/.test(r2.reply), r2.reply);
  const r3 = e.handle("sara dot khan at gmail dot com");
  const b = booked(r3);
  assert(b, r3.reply);
  assert.strictEqual(b.booking.name, "Sara Khan");
  assert.strictEqual(b.booking.phone, "(555) 123-4567");
  assert.strictEqual(b.booking.email, "sara.khan@gmail.com");
  assert.strictEqual(b.booking.timeLabel, "10:00 am");
  assert(/sms and email/.test(r3.reply), r3.reply);
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.label === "10:00 am").status, "yours");
});

t("reminders: confirmation sent now, 24h and 2h scheduled, per channel", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e, /^1[0-1]:00 am$/) || freeTomorrow(e);
  book(e, when(slot), { email: "ana at gmail dot com" });
  const box = e.outbox();
  assert.strictEqual(box.length, 6, "3 messages x 2 channels");
  assert(box.some((m) => m.kind === "Confirmation" && m.channel === "SMS" && m.status === "sent" && m.to === "(555) 123-4567"));
  assert(box.some((m) => m.kind === "24-hour reminder" && m.channel === "Email" && m.status === "scheduled" && m.to === "ana@gmail.com"));
  assert(box.some((m) => m.kind === "2-hour reminder" && m.status === "scheduled"));
  assert(box.every((m) => /Bright Smile Dental/.test(m.text)));
});

t("declining SMS but giving email sends email only", () => {
  const e = createEngine({ now: NOW });
  const r = book(e, when(freeTomorrow(e)), { consent: "no", email: "ana at gmail dot com" });
  assert(booked(r));
  assert(e.outbox().every((m) => m.channel === "Email"));
});

t("declining everything: booked, no reminders, staff is warned", () => {
  const e = createEngine({ now: NOW });
  const r = book(e, when(freeTomorrow(e)), { consent: "no", email: "no" });
  assert(booked(r));
  assert(/won't send any reminders/.test(r.reply), r.reply);
  assert.strictEqual(e.outbox().length, 0);
  assert(e.inbox().some((n) => /NO REMINDER CHANNEL/.test(n.detail)));
});

t("a bad phone number is re-asked, not accepted", () => {
  const e = createEngine({ now: NOW });
  e.handle("book a cleaning tomorrow at " + when(freeTomorrow(e)));
  e.handle("Ana Ruiz");
  const r = e.handle("12345");
  assert(/couldn't catch a full phone number/.test(r.reply), r.reply);
  assert(!booked(r));
});

t("doctor/staff inbox gets the booking with patient contact details", () => {
  const e = createEngine({ now: NOW });
  book(e, when(freeTomorrow(e)), { email: "ana at gmail dot com" });
  const n = e.inbox()[0];
  assert.strictEqual(n.level, "success");
  assert(/New booking: Ana Ruiz/.test(n.title));
  assert(/\(555\) 123-4567/.test(n.detail) && /ana@gmail\.com/.test(n.detail));
  assert(n.via.includes("Email to front desk") && n.via.includes("Google Calendar event"));
});

t("one-sentence booking fills everything it can", () => {
  const { out } = convo(["book a check-up on friday at 2pm", "my name is Ali"]);
  assert(/mobile number/.test(last(out).reply), last(out).reply);
});

t("closed on Sunday is refused and re-asked", () => {
  const { out } = convo(["book a cleaning on sunday"]);
  assert(/closed on Sundays/.test(out[0].reply));
  assert(/Which day/.test(out[0].reply));
});

t("outside hours is refused", () => {
  const { out } = convo(["book a filling tomorrow at 7pm"]);
  assert(/not open at 7:00 pm/.test(out[0].reply));
});

t("taken slot is refused and alternatives offered", () => {
  const e = createEngine({ now: NOW });
  const busy = e.calendar(3)[1].slots.find((s) => s.status === "busy");
  assert(busy, "there is at least one busy slot to test");
  const r = e.handle("book a cleaning tomorrow at " + when(busy));
  assert(/already taken/.test(r.reply), r.reply);
  assert(/What time/.test(r.reply));
});

t("double booking the same slot is prevented", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e);
  book(e, when(slot));
  const r = e.handle("book a cleaning tomorrow at " + when(slot));
  assert(/already taken/.test(r.reply), r.reply);
});

t("cancel by phone frees the slot, notifies staff, messages the patient", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e);
  book(e, when(slot));
  const r = e.handle("please cancel my appointment");
  assert(r.events.some((x) => x.type === "cancelled"));
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.label === slot.label).status, "free");
  assert(e.inbox().some((n) => n.level === "warn" && /Cancelled: Ana Ruiz/.test(n.title)));
  const box = e.outbox();
  assert(box.some((m) => m.kind === "Cancellation notice" && m.status === "sent"));
  assert(box.filter((m) => /reminder/.test(m.kind)).every((m) => m.status === "cancelled"), "pending reminders are cancelled");
  assert.strictEqual(e.bookings()[0].status, "cancelled");
});

t("cancelSlot from the calendar works once, then returns null", () => {
  const e = createEngine({ now: NOW });
  const day = e.calendar(3)[1];
  const slot = freeTomorrow(e);
  book(e, when(slot));
  assert.strictEqual(e.cancelSlot(day.date, slot.minutes).name, "Ana Ruiz");
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.minutes === slot.minutes).status, "free");
  assert.strictEqual(e.cancelSlot(day.date, slot.minutes), null);
});

t("callback request collects name + number and alerts staff", () => {
  const { out, e } = convo(["can you call me back later", "Omar Ali", "555 987 6543"]);
  assert(/name/.test(out[0].reply));
  assert(/phone|number/.test(out[1].reply));
  assert(last(out).events.some((x) => x.type === "callback"));
  const n = e.inbox()[0];
  assert(/Callback requested: Omar Ali/.test(n.title) && /\(555\) 987-6543/.test(n.detail));
});

t("human transfer works, also mid-booking, and rings the front desk", () => {
  const { out, e } = convo(["I want to book", "let me speak to a person"]);
  assert(last(out).events.some((x) => x.type === "transfer"));
  assert.strictEqual(e.inbox()[0].level, "urgent");
});

t("emergency offers transfer; yes connects and pages the on-call dentist", () => {
  const { out, e } = convo(["my face is swollen and I have a toothache", "yes please"]);
  assert(/emergency/.test(out[0].reply));
  assert(last(out).events.some((x) => x.type === "transfer"));
  assert(/EMERGENCY/.test(e.inbox()[0].title));
  assert(e.inbox()[0].via.some((v) => /SMS to Dr\. Lee/.test(v)));
});

t("unknown input falls back, then offers transfer", () => {
  const { out } = convo(["blah blah", "asdf qwerty"]);
  assert(/didn't catch/.test(out[0].reply));
  assert(/transfer you/.test(out[1].reply));
});

t("name is not stolen from 'I'm looking for...'", () => {
  const { out } = convo(["I'm looking for a whitening appointment"]);
  assert(!/Looking/.test(out[0].reply));
  assert(/Which day/.test(out[0].reply));
});

t("bare number accepted as a time when asked", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e, /^[1-4]:00 pm$/);
  assert(slot, "a free afternoon on-the-hour slot exists");
  e.handle("book a cleaning tomorrow");
  e.handle(slot.label.split(":")[0]);
  const r = e.handle("Omar");
  assert(/mobile number/.test(r.reply), r.reply);
});

t("click-to-book phrase starts a booking with day and time filled", () => {
  const e = createEngine({ now: NOW });
  const free = e.calendar(3)[2].slots.find((s) => s.status === "free");
  const r = e.handle("I'd like to book Thursday at " + free.label);
  assert(/Which service/.test(r.reply), r.reply);
  assert(/name/.test(e.handle("a cleaning").reply), "day and time came from the click, so the name is next");
});

t("markSent moves a scheduled reminder to sent and logs it for staff", () => {
  const e = createEngine({ now: NOW });
  book(e, when(freeTomorrow(e)));
  const m = e.outbox().find((x) => x.status === "scheduled");
  assert(e.markSent(m.id));
  assert.strictEqual(e.outbox().find((x) => x.id === m.id).status, "sent");
  assert(!e.markSent(m.id), "cannot send twice");
  assert(/sent to Ana Ruiz/.test(e.inbox()[0].title));
});

t("save and load: bookings, messages and inbox survive a reload", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e);
  book(e, when(slot), { email: "ana at gmail dot com" });
  const saved = e.exportState();
  const e2 = createEngine({ now: NOW });
  assert(e2.importState(saved));
  assert.strictEqual(e2.bookings().length, 1);
  assert.strictEqual(e2.bookings()[0].email, "ana@gmail.com");
  assert.strictEqual(e2.outbox().length, 6);
  assert.strictEqual(e2.inbox().length, e.inbox().length);
  assert.strictEqual(e2.calendar(3)[1].slots.find((s) => s.minutes === slot.minutes).status, "yours");
  assert(!createEngine({ now: NOW }).importState("not json"));
});

t("a day given as a number is understood (the bug: '17' was ignored)", () => {
  for (const say of ["17", "the 17th", "17 dec", "dec 17", "17th of December"]) {
    const e = createEngine({ now: NOW });
    e.handle("book a cleaning");
    const r = e.handle(say);
    assert(/What time on Thursday 17 Dec/.test(r.reply), say + " -> " + r.reply);
  }
});

t("an answer that cannot be understood is acknowledged, not silently repeated", () => {
  const e = createEngine({ now: NOW });
  e.handle("book a cleaning");
  const r = e.handle("whenever really");
  assert(/didn't catch that/.test(r.reply) && /Which day/.test(r.reply), r.reply);
  const r2 = e.handle("banana");
  assert(/didn't catch that/.test(r2.reply), r2.reply);
});

t("a closed date by number is refused", () => {
  const e = createEngine({ now: NOW });
  e.handle("book a cleaning");
  const r = e.handle("20 dec"); // Sunday
  assert(/closed on Sundays/.test(r.reply), r.reply);
});

t("spoken times are understood only when a time was asked for", () => {
  for (const [say, label] of [["half past two", "2:30 pm"], ["around ten", "10:00 am"], ["quarter to three", "2:45 pm"], ["nine thirty", "9:30 am"]]) {
    const e = createEngine({ now: NOW });
    e.handle("book a cleaning on friday");
    const r = e.handle(say);
    assert(/name|already taken|not open/.test(r.reply), say + " -> " + r.reply);
  }
  const e = createEngine({ now: NOW });
  const r = e.handle("I need one cleaning");
  assert(/Which day/.test(r.reply), "'one' must not become 1 o'clock: " + r.reply);
});

t("giving other details while asked for the service is not 'didn't catch that'", () => {
  const e = createEngine({ now: NOW });
  e.handle("book");
  const r = e.handle("thursday");
  assert(!/didn't catch/.test(r.reply) && /Which service/.test(r.reply), r.reply);
});

t("'when is my appointment' answers from the booking, or says there is none", () => {
  const e = createEngine({ now: NOW });
  assert(/don't have one yet/.test(e.handle("when is my appointment?").reply));
  book(e, when(freeTomorrow(e)));
  const r = e.handle("what time is my appointment");
  assert(/teeth cleaning/.test(r.reply) && /Ana Ruiz/.test(r.reply), r.reply);
});

t("reschedule frees the old slot, keeps contact details, asks only for day and time", () => {
  const e = createEngine({ now: NOW });
  const slot = freeTomorrow(e);
  book(e, when(slot), { email: "ana at gmail dot com" });
  const r = e.handle("I need to reschedule");
  assert(/released your/.test(r.reply) && /Which day/.test(r.reply), r.reply);
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.minutes === slot.minutes).status, "free");
  assert(r.events.some((x) => x.type === "cancelled"));
  e.handle("thursday");
  const other = e.calendar(3)[2].slots.find((s) => s.status === "free");
  const r2 = e.handle(when(other));
  const b = booked(r2);
  assert(b, r2.reply); // no name/phone/consent questions again
  assert.strictEqual(b.booking.phone, "(555) 123-4567");
  assert.strictEqual(b.booking.email, "ana@gmail.com");
  assert.strictEqual(e.bookings().filter((x) => x.status === "booked").length, 1);
});

t("pain is treated as an emergency, also in the middle of a booking", () => {
  assert(/emergency/.test(convo(["my tooth hurts"]).out[0].reply));
  assert(/emergency/.test(last(convo(["book a cleaning", "actually my tooth hurts a lot"]).out).reply));
  assert(/discomfort/.test(convo(["does whitening hurt?"]).out[0].reply));
});

t("common questions are answered, not rejected", () => {
  const ask = (q) => convo([q]).out[0].reply;
  assert(/not a person/.test(ask("are you a human?")));
  assert(/Walk-ins/.test(ask("do you take walk ins?")));
  assert(/30 minutes/.test(ask("how long does a cleaning take")));
  assert(/010-2030/.test(ask("whats your number")));
  assert(/I can book/.test(ask("what can you do")));
});

t("a question during a booking is answered and the booking continues", () => {
  const r = last(convo(["book a cleaning", "where are you?"]).out).reply;
  assert(/42 Market Street/.test(r) && /Which day/.test(r), r);
});

t("treatments not on the list get a check-up offer", () => {
  const { out } = convo(["i want a root canal", "yes"]);
  assert(/can't book root canal/.test(out[0].reply), out[0].reply);
  assert(/Which day/.test(out[1].reply), out[1].reply);
});

t("part of day narrows the times, and a changed service is confirmed", () => {
  const r = last(convo(["book a cleaning next monday", "morning"]).out).reply;
  assert(!/catch/.test(r) && !/pm/.test(r), r);
  assert(/changed to teeth whitening/.test(last(convo(["book a cleaning tomorrow at 12pm", "actually make it whitening"]).out).reply));
});

t("local and international numbers are kept as dialled", () => {
  assert.strictEqual(parsePhone("03001234567"), "03001234567");
  assert.strictEqual(parsePhone("+92 300 1234567"), "+923001234567");
});

t("a new call does not continue the last call's half-finished booking", () => {
  const { e } = convo(["book a cleaning"]);
  e.newCall();
  assert(/How can I help/.test(e.handle("hello").reply));
});

console.log("\n" + n + " tests passed");
