export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function element(tag: string, className = "", text = "", children: Node[] = []): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  node.append(...children);
  return node;
}

export function button(label: string, className: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const node = element("button", className, label) as HTMLButtonElement;
  node.type = "button";
  node.onclick = () => run(node);
  return node;
}

/** A button that is on or off. The change returns whether it is now on. */
export function toggleChip(label: string, className: string, on: boolean, change: () => boolean): HTMLButtonElement {
  const chip = button(label, className, () => chip.setAttribute("aria-pressed", String(change())));
  chip.setAttribute("aria-pressed", String(on));
  return chip;
}

/** The first tap asks, the second one does it. A quick double tap doesn't count, and after a while it's forgotten. */
export function confirmTap(node: HTMLButtonElement, question: string, run: () => Promise<void>): void {
  const label = node.textContent;
  const first = node.onclick;
  node.textContent = question;
  node.classList.add("danger");
  node.disabled = true;
  setTimeout(() => (node.disabled = false), 600);
  const reset = () => {
    clearTimeout(forget);
    node.textContent = label;
    node.classList.remove("danger");
    node.disabled = false;
    node.onclick = first;
  };
  const forget = setTimeout(reset, 6000);
  node.onclick = async () => {
    clearTimeout(forget);
    node.disabled = true;
    await run();
    reset();
  };
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

export function formatDate(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const formatDay = (time: number) => new Date(time).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

/** Shows a message under a form, also when it would be further down than the screen. */
export function tell(node: HTMLElement, message: string): void {
  node.textContent = message;
  if (message) node.scrollIntoView({ block: "nearest" });
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
