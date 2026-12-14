// Fills the contact email on the privacy page from the server's CONTACT_EMAIL setting.
(function () {
  'use strict';
  fetch('/api/config')
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (cfg) {
      if (!cfg || !cfg.contactEmail) return;
      document.querySelectorAll('[data-contact]').forEach(function (el) {
        el.textContent = cfg.contactEmail;
      });
    })
    .catch(function () { /* keep the fallback text */ });
})();
