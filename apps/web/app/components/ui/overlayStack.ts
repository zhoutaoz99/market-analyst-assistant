type EscapeHandler = () => void;

const stack: EscapeHandler[] = [];
let listening = false;

function handleKeyDown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  const top = stack[stack.length - 1];
  if (top) {
    event.preventDefault();
    top();
  }
}

export function registerEscapeHandler(handler: EscapeHandler): () => void {
  if (typeof window === "undefined") return () => undefined;
  stack.push(handler);
  if (!listening) {
    window.addEventListener("keydown", handleKeyDown);
    listening = true;
  }
  return () => {
    const idx = stack.lastIndexOf(handler);
    if (idx >= 0) stack.splice(idx, 1);
    if (stack.length === 0 && listening) {
      window.removeEventListener("keydown", handleKeyDown);
      listening = false;
    }
  };
}
