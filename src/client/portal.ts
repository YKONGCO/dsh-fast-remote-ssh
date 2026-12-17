import { useEffect, useState } from "react";

const PORTAL_ID = "dsh-remote-ssh-portal";

/** Whether the host currently renders a dark palette. */
export function hostPrefersDark(): boolean {
  if (typeof document === "undefined") return false;
  if (document.body.hasAttribute("data-ds-dark-theme")) return true;
  try {
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  } catch {
    return false;
  }
}

/** Keeps a surface's `data-theme` in step with the host palette. */
export function useHostTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    hostPrefersDark() ? "dark" : "light",
  );
  useEffect(() => {
    const update = () => setTheme(hostPrefersDark() ? "dark" : "light");
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-ds-dark-theme", "class", "style"],
    });
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener?.("change", update);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, []);
  return theme;
}

/**
 * Radix portals render their content as a child of `document.body`, which
 * would put it outside our scoped stylesheet and outside the host theme
 * variables resolved on our root. Keeping one themed host node and handing it
 * to every portal keeps dialogs, selects and menus looking like the rest of
 * the plugin, without touching the host document.
 */
export function sshPortalContainer(): HTMLElement {
  let element = document.getElementById(PORTAL_ID);
  if (!element) {
    element = document.createElement("div");
    element.id = PORTAL_ID;
    element.className = "dsh-remote-ssh-root dsh-remote-ssh-portal";
    document.body.appendChild(element);
  }
  element.dataset.theme = hostPrefersDark() ? "dark" : "light";
  return element;
}

/** Called by the main surface whenever it resolves a concrete theme. */
export function syncPortalTheme(theme: "light" | "dark"): void {
  const element = document.getElementById(PORTAL_ID);
  if (element) element.dataset.theme = theme;
}
