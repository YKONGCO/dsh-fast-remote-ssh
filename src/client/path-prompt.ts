export type PathPromptOptions = {
  title: string;
  description?: string;
  placeholder?: string;
  confirmLabel?: string;
  multiple?: boolean;
};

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
    document.body.append(overlay);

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
