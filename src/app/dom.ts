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

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function formatSize(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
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

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
