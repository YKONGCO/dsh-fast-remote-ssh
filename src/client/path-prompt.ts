import { sshPortalContainer } from "./portal";

export type PathPromptOptions = {
  title: string;
  description?: string;
  placeholder?: string;
  confirmLabel?: string;
  multiple?: boolean;
};

type HostDirectoryPicker = () => Promise<string | null>;

let hostDirectoryPicker: HostDirectoryPicker | null = null;

/**
 * Called by the plugin entry when the host exposes `uiWorkspace`, wiring the
 * platform folder chooser (native dialog on desktop, browse dialog on web).
 */
export function setHostDirectoryPicker(picker: HostDirectoryPicker | null): void {
  hostDirectoryPicker = picker;
}

/**
 * Pick one local directory: the host chooser first, ours as the fallback.
 * Returns null when the person cancels either dialog.
 */
export async function pickLocalDirectory(): Promise<string | null> {
  if (hostDirectoryPicker) {
    try {
      const picked = await hostDirectoryPicker();
      if (typeof picked === "string" && picked.trim()) return picked;
      return null;
    } catch (error) {
      console.warn("[dsh-remote-ssh] 宿主目录选择不可用，改用路径输入框", error);
    }
  }
  const paths = await promptPaths({
    title: "选择本地目录",
    description: "填写本机绝对路径（由 Harness 宿主进程访问）",
    placeholder: "例如 D:/data 或 /home/user/data",
    confirmLabel: "使用此目录",
  });
  return paths && paths.length ? paths[0] : null;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  if (props.className) node.className = props.className;
  return node;
}

export function promptPaths(
  options: PathPromptOptions,
): Promise<string[] | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const overlay = element("div", { className: "path-prompt-overlay" });
    const dialog = element("div", {
      className: "path-prompt-dialog",
      role: "dialog",
    });
    dialog.setAttribute("aria-modal", "true");
    const title = element("h2", { className: "path-prompt-title" });
    title.textContent = options.title;
    dialog.append(title);
    if (options.description) {
      const description = element("p", { className: "path-prompt-description" });
      description.textContent = options.description;
      dialog.append(description);
    }
    const input = options.multiple
      ? element("textarea", {
          className: "path-prompt-input",
          rows: 4,
          placeholder: options.placeholder ?? "每行填写一个本地路径",
        })
      : element("input", {
          className: "path-prompt-input",
          type: "text",
          placeholder: options.placeholder ?? "填写本地路径",
        });
    input.setAttribute("aria-label", options.title);
    dialog.append(input);
    const error = element("p", { className: "path-prompt-error" });
    error.hidden = true;
    dialog.append(error);
    const actions = element("div", { className: "path-prompt-actions" });
    const cancel = element("button", { className: "path-prompt-button" });
    cancel.type = "button";
    cancel.textContent = "取消";
    const confirm = element("button", {
      className: "path-prompt-button primary",
    });
    confirm.type = "button";
    confirm.textContent = options.confirmLabel ?? "确定";
    actions.append(cancel, confirm);
    dialog.append(actions);
    overlay.append(dialog);
    // Rendered inside our themed portal host so the scoped stylesheet and
    // palette variables reach the dialog, the same way dialogs and menus do.
    sshPortalContainer().append(overlay);

    const close = (value: string[] | null) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };
    const submit = () => {
      const raw = "value" in input ? input.value : "";
      const paths = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (!paths.length) {
        error.hidden = false;
        error.textContent = "请填写至少一个本地路径";
        return;
      }
      close(paths);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(null);
      } else if (event.key === "Enter" && !options.multiple) {
        event.preventDefault();
        submit();
      }
    };
    document.addEventListener("keydown", onKey, true);
    cancel.addEventListener("click", () => close(null));
    confirm.addEventListener("click", submit);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close(null);
    });
    input.focus();
  });
}

export async function promptPath(
  options: PathPromptOptions,
): Promise<string | null> {
  const paths = await promptPaths({ ...options, multiple: false });
  return paths && paths.length ? paths[0] : null;
}
