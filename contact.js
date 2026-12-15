(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);

  // Shows the contact section only when a delivery key is configured, then wires the form.
  window.initContact = function () {
    const key = window.SITE && window.SITE.formKey;
    const section = $("contact");
    const navBtn = document.querySelector('[data-action="contact"]');
    if (!section) return;
    section.hidden = !key;
    if (navBtn) navBtn.hidden = !key;
    if (!key) return;

    const form = $("leadForm"), status = $("leadStatus"), send = $("leadSend");
    if (form.dataset.wired) return;
    form.dataset.wired = "1";

    const say = (msg, kind) => {
      status.textContent = msg;
      status.className = "lead-status " + (kind || "");
    };

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (form.elements.botcheck.checked) return; // hidden trap field: only bots tick it
      const f = form.elements;
      const payload = {
        access_key: key,
        subject: "New enquiry from your AI Voice Receptionist demo",
        from_name: "AI Voice Receptionist demo",
        name: f.name.value.trim(),
        email: f.email.value.trim(),
        phone: f.phone.value.trim(),
        business: f.business.value.trim(),
        message: f.message.value.trim(),
        page: location.href,
      };
      send.disabled = true;
      say("Sending...", "");
      try {
        const res = await fetch("https://api.web3forms.com/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || "send failed");
        form.reset();
        say("Thank you! Your message is on its way. I will reply by email soon.", "ok");
        setTimeout(() => (send.disabled = false), 8000); // stops accidental double sends
      } catch (err) {
        send.disabled = false;
        say("Sorry, that did not send. Please try again, or message me on Upwork.", "bad");
      }
    });
  };

  window.initContact();
})();
