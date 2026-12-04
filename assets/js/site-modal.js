(() => {
  "use strict";

  const DIALOG_ID = "siteModalDialog";
  let dialog = null;
  let frame = null;
  let titleElement = null;
  let closeButton = null;

  function ensureDialog() {
    if (dialog && dialog.isConnected) return dialog;

    dialog = document.createElement("dialog");
    dialog.id = DIALOG_ID;
    dialog.className = "site-modal-dialog";
    dialog.setAttribute("aria-label", "Отворено съдържание");
    dialog.innerHTML = `
      <div class="site-modal-shell">
        <div class="site-modal-header">
          <div class="site-modal-title" id="siteModalTitle"></div>
          <button class="site-modal-close" type="button" aria-label="Затвори прозореца" title="Затвори">×</button>
        </div>
        <iframe class="site-modal-frame" title="Отворено съдържание"></iframe>
      </div>
    `;

    document.body.appendChild(dialog);
    frame = dialog.querySelector(".site-modal-frame");
    titleElement = dialog.querySelector(".site-modal-title");
    closeButton = dialog.querySelector(".site-modal-close");

    closeButton.addEventListener("click", closeSiteModal);
    dialog.addEventListener("click", event => {
      if (event.target === dialog) closeSiteModal();
    });
    dialog.addEventListener("close", () => {
      document.body.classList.remove("site-modal-open");
      if (frame) frame.src = "about:blank";
    });

    return dialog;
  }

  function withModalFlag(value) {
    const target = new URL(value, window.location.href);
    target.searchParams.set("modal", "1");
    return target.href;
  }

  function openSiteModal(url, title = "") {
    // When invoked inside a modal iframe, reuse the existing parent modal
    // instead of stacking another dialog inside the embedded page.
    if (window.parent !== window && typeof window.parent.openSiteModal === "function") {
      window.parent.openSiteModal(url, title);
      return;
    }

    const activeDialog = ensureDialog();
    titleElement.textContent = title;
    activeDialog.setAttribute("aria-label", title || "Отворено съдържание");
    frame.title = title || "Отворено съдържание";
    frame.src = withModalFlag(url);

    if (!activeDialog.open) {
      document.body.classList.add("site-modal-open");
      activeDialog.showModal();
    }
  }

  function closeSiteModal() {
    if (window.parent !== window && typeof window.parent.closeSiteModal === "function") {
      window.parent.closeSiteModal();
      return;
    }

    const activeDialog = document.getElementById(DIALOG_ID);
    if (activeDialog?.open) activeDialog.close();
  }

  window.openSiteModal = openSiteModal;
  window.closeSiteModal = closeSiteModal;
})();
