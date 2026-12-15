const assert = require("assert");
const { createEngine } = require("../engine.js");
const NOW = () => new Date(2026, 11, 15, 8, 0); // Tue 15 Dec 2026, 08:00

function convo(lines) {
  const e = createEngine({ now: NOW });
  const out = lines.map((l) => ({ say: l, ...e.handle(l) }));
  return { e, out };
}
const last = (o) => o[o.length - 1];
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };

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

t("full booking over several turns", () => {
  const { out, e } = convo(["I'd like to book an appointment", "a cleaning", "tomorrow", "10am", "Sara Khan"]);
  const b = last(out).events.find((x) => x.type === "booked");
  assert(b, "booked event");
  assert.strictEqual(b.booking.name, "Sara Khan");
  assert.strictEqual(b.booking.service, "cleaning");
  assert(/Wed 16 Dec/.test(b.booking.dateLabel.slice(0, 3) + " " + b.booking.dateLabel.split(" ").slice(1).join(" ")) || /Wednesday 16 Dec/.test(b.booking.dateLabel));
  assert.strictEqual(b.booking.timeLabel, "10:00 am");
  // calendar now shows it as "yours"
  const slot = e.calendar(3)[1].slots.find((s) => s.label === "10:00 am");
  assert.strictEqual(slot.status, "yours");
});

t("one-sentence booking fills everything", () => {
  const { out } = convo(["book a check-up on friday at 2pm", "my name is Ali"]);
  const b = last(out).events.find((x) => x.type === "booked");
  assert(b); assert.strictEqual(b.booking.name, "Ali"); assert.strictEqual(b.booking.timeLabel, "2:00 pm");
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
  const cal = e.calendar(3)[1]; // tomorrow
  const busy = cal.slots.find((s) => s.status === "busy");
  assert(busy, "there is at least one busy slot to test");
  const r = e.handle("book a cleaning tomorrow at " + busy.label.replace(" ", ""));
  assert(/already taken/.test(r.reply), r.reply);
  assert(/What time/.test(r.reply));
});

t("double booking the same slot is prevented", () => {
  const e = createEngine({ now: NOW });
  const free = e.calendar(3)[1].slots.find((s) => s.status === "free");
  const when = free.label.replace(" ", "");
  e.handle("book a cleaning tomorrow at " + when); e.handle("Ana");
  const r = e.handle("book a cleaning tomorrow at " + when);
  assert(/already taken/.test(r.reply), r.reply);
});

t("cancel removes the booking from the calendar", () => {
  const e = createEngine({ now: NOW });
  const free = e.calendar(3)[1].slots.find((s) => s.status === "free");
  e.handle("book a cleaning tomorrow at " + free.label.replace(" ", "")); e.handle("Ana");
  const r = e.handle("please cancel my appointment");
  assert(r.events.some((x) => x.type === "cancelled"));
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.label === free.label).status, "free");
});

t("human transfer works, also mid-booking", () => {
  const { out } = convo(["I want to book", "let me speak to a person"]);
  assert(last(out).events.some((x) => x.type === "transfer"));
});

t("emergency offers transfer and yes connects", () => {
  const { out } = convo(["my face is swollen and I have a toothache", "yes please"]);
  assert(/emergency/.test(out[0].reply));
  assert(last(out).events.some((x) => x.type === "transfer"));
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
  const slot = e.calendar(3)[1].slots.find((s) => s.status === "free" && /^[1-4]:00 pm$/.test(s.label));
  assert(slot, "a free afternoon on-the-hour slot exists");
  const hour = slot.label.split(":")[0];
  e.handle("book a cleaning tomorrow");
  e.handle(hour);
  const r = e.handle("Omar");
  const b = r.events.find((x) => x.type === "booked");
  assert(b, r.reply); assert.strictEqual(b.booking.timeLabel, slot.label);
});

t("cancelSlot frees a booked slot and ignores free ones", () => {
  const e = createEngine({ now: NOW });
  const day = e.calendar(3)[1];
  const free = day.slots.find((s) => s.status === "free");
  e.handle("book a cleaning tomorrow at " + free.label.replace(" ", "")); e.handle("Ana");
  assert.strictEqual(e.cancelSlot(day.date, free.minutes).name, "Ana");
  assert.strictEqual(e.calendar(3)[1].slots.find((s) => s.minutes === free.minutes).status, "free");
  assert.strictEqual(e.cancelSlot(day.date, free.minutes), null);
});

t("click-to-book phrase starts a booking with day and time filled", () => {
  const e = createEngine({ now: NOW });
  const free = e.calendar(3)[2].slots.find((s) => s.status === "free");
  const r = e.handle("I'd like to book Thursday at " + free.label);
  assert(/Which service/.test(r.reply), r.reply);
  e.handle("a cleaning");
  const r2 = e.handle("Maya");
  assert(r2.events.some((x) => x.type === "booked"), r2.reply);
});

console.log("\n" + n + " tests passed");
