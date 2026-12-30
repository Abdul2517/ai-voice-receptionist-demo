# AI Voice Receptionist (live demo)

A working demo of an AI receptionist for a small business. A caller can **talk or type**, get answers from a FAQ, **book, and cancel appointments** on a live calendar, ask for a human, and see every call **logged with a transcript and outcome**.

The demo business is a dental clinic ("Bright Smile Dental"), but the same flow fits salons, clinics, repair shops, law offices and any business that loses calls.

## What it does

- Answers common questions: opening hours, location, prices, services, insurance
- Books appointments by conversation: service, day, time and name, in any order or all in one sentence
- Checks availability: refuses closed days, times outside opening hours and taken slots, and offers free alternatives
- Cancels a booking made during the call
- Detects emergencies and offers a transfer to a human
- Hands over to a person whenever the caller asks
- Logs every call: outcome, duration and full transcript, with live stats (calls, bookings, transfers, average time)
- Click a free calendar slot to start booking it, or click a booked slot to cancel it
- 3-day and 5-day calendar views
- Export the call log as a CSV file, or reset the whole demo
- The header buttons jump straight to each feature: start a call, open the calendar, see the call log, watch a human hand-off, or open the clinic view
- Collects what a clinic needs to send reminders: name, mobile number, permission to text it, and an optional email. Nothing is booked without a number, and a patient who declines every channel is flagged to the staff
- Clinic view for the doctor's team: notifications (new bookings, emergencies, callback requests, cancellations) with the channels they would go out on, a patients and bookings table, and a reminders outbox (confirmation now, 24-hour and 2-hour reminders) with a "Send now" button to simulate sending
- Callback requests: the agent takes a name and number and alerts the front desk
- Everything is saved automatically in the browser (localStorage), survives a reload, and each table downloads as a CSV file (notifications, patients, reminders, call log). Reset demo clears it
- Voice input and spoken replies in the browser (Chrome or Edge); typing works everywhere

## What is real and what is simulated

| Part | In this demo | In a production system |
|---|---|---|
| Phone line | Browser microphone | Your phone number through a telephony provider such as Twilio |
| Understanding | Rule-based engine in `engine.js` | LLM (OpenAI or Claude) answering from your own FAQ and documents |
| Calendar | Sample data in the page | Google Calendar or your booking system |
| Call log | Kept in the page | Your CRM, a sheet or a database |
| Saved data | This browser's localStorage, plus CSV download | A database or Google Sheet shared by the whole team |
| Reminders and staff alerts | Queued in the Clinic view, nothing is sent | SMS (Twilio), email, and an SMS, Slack or email alert to the doctor |

The booking logic (slot filling, availability checks, cancel, hand-off) is real and covered by tests. The calendar availability is sample data, and no data leaves your browser.

## Run it

No build step and no API keys.

```bash
python -m http.server 8765      # or any static server
# open http://localhost:8765
```

Run the tests (Node 18 or newer):

```bash
node tests/engine.test.js
```

## Files

- `engine.js`: conversation and booking logic (no DOM, runs in the browser and in Node)
- `app.js`: user interface, speech recognition, speech synthesis, call log
- `index.html`, `style.css`: page
- `contact.js`, `site-config.js`: optional contact form and its settings
- `tests/engine.test.js`: 32 conversation, booking, reminder and save/load tests

## Customising it for a client

Everything about the business lives in one object, `CONFIG` at the top of `engine.js`: business name, agent name, phone, address, opening hours, services and prices, and the staff contact shown in the Clinic view. Change those and the same agent works for a salon, a law office or a repair shop. The wording of replies is in the same file.

To turn the demo into the real thing, the engine is replaced by an LLM (OpenAI or Claude) with tools for the calendar and CRM, the browser microphone by a phone number (Twilio or similar), and the simulated reminders by real SMS and email. The page, the Clinic view and the CSV export stay as they are.

## Contact form (how enquiries reach the owner)

The page has an optional "Get this for your business" form. It is hidden until you set an access key in `site-config.js`, and it sends only what the visitor types into the form. Nothing typed into the demo itself leaves the visitor's browser.

1. Go to https://web3forms.com and enter the email address that should receive enquiries.
2. Paste the access key they email you into `site-config.js` (`formKey`).
3. Redeploy. The form and its header button appear.

The same key also emails the site owner when a visitor tries the demo (once a day per browser), and passes on an email address given at the booking's email question. The page says so to visitors.

Your email address is never written into the page or this repository. A static GitHub or Vercel page cannot offer a secure user login, so this is a contact form, not an account system.

## License

Copyright (c) Abdul Wahab. All rights reserved. This repository is public so you can see how the demo works and try it. It is not open source: please contact me before using it, in whole or in part, in a project or product.

## Need one for your business?

I build AI voice agents and chatbots connected to your calendar, CRM and phone line. Message me on Upwork with your business type and I will tell you what is possible, how long it takes and what it costs.
