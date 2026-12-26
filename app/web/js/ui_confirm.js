// ui_confirm.js: accessible in-page confirmation dialog.
//
// WKWebView without a UIDelegate returns false from window.confirm, locking
// operators out of discarding unsaved edits. This modal overlay works
// identically in WKWebView, Playwright, and jsdom.

/**
 * @typedef {{overlay: HTMLElement, message: HTMLElement,
 *   cancel: HTMLButtonElement, accept: HTMLButtonElement}} ConfirmElements
 */

/**
 * True when `el` is still in the document and can receive focus again.
 * @param {HTMLElement | null} el
 */
function canRestoreFocus(el) {
  return (
    el !== null &&
    el.isConnected &&
    !el.hidden &&
    !(/** @type {HTMLButtonElement} */ (el).disabled) &&
    el.closest("[hidden], [inert], fieldset:disabled") === null
  );
}

/**
 * Wire the in-page confirmation dialog into `els`.
 * @param {Document} doc
 * @param {ConfirmElements} els
 */
export function mountConfirmDialog(doc, els) {
  /** @type {((confirmed: boolean) => void) | null} */
  let pending = null;
  /** @type {Array<[Element, boolean]>} */
  let savedInert = [];
  /** @type {HTMLElement | null} */
  let previousFocus = null;

  /** @param {boolean} confirmed */
  function finish(confirmed) {
    const resolve = /** @type {(confirmed: boolean) => void} */ (pending);
    const target = previousFocus;
    pending = null;
    previousFocus = null;
    els.overlay.hidden = true;
    els.message.textContent = "";
    for (const [el, wasInert] of savedInert) {
      el.toggleAttribute("inert", wasInert);
    }
    savedInert = [];
    if (canRestoreFocus(target)) {
      /** @type {HTMLElement} */ (target).focus();
    }
    resolve(confirmed);
  }

  els.cancel.addEventListener("click", () => finish(false));
  els.accept.addEventListener("click", () => finish(true));
  doc.addEventListener("keydown", (event) => {
    if (pending === null) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(false);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const target =
        doc.activeElement === els.cancel
          ? els.accept
          : doc.activeElement === els.accept
            ? els.cancel
            : event.shiftKey
              ? els.accept
              : els.cancel;
      target.focus();
    }
  });

  return {
    /** Whether a confirmation prompt is currently open. */
    isOpen() {
      return pending !== null;
    },
    /**
     * Ask the operator to confirm `message`; resolves true on accept, false on Cancel/Escape.
     * @param {string} message
     * @param {string} [acceptLabel]
     * @returns {Promise<boolean>}
     */
    ask(message, acceptLabel = "Discard") {
      if (pending !== null) {
        return Promise.resolve(false);
      }
      previousFocus = /** @type {HTMLElement | null} */ (doc.activeElement);
      savedInert = [...doc.querySelectorAll("header, main")].map((el) => [
        el,
        el.hasAttribute("inert"),
      ]);
      for (const [el] of savedInert) {
        el.toggleAttribute("inert", true);
      }
      els.message.textContent = message;
      els.accept.textContent = acceptLabel;
      els.overlay.hidden = false;
      els.cancel.focus();
      return new Promise((resolve) => {
        pending = resolve;
      });
    },
  };
}
