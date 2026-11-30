"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { registerEscapeHandler } from "./overlayStack";

interface DrawerProps {
  ariaLabel: string;
  size?: "default" | "narrow" | "fullscreen";
  onClose: () => void;
  children: React.ReactNode;
}

export function Drawer({ ariaLabel, size = "default", onClose, children }: DrawerProps) {
  useEffect(() => registerEscapeHandler(onClose), [onClose]);

  if (typeof document === "undefined") return null;

  const sizeClass = size === "narrow" ? "narrow" : size === "fullscreen" ? "fullscreen" : "";

  return createPortal(
    <div
      className="overlay drawer-mode"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className={`drawer-panel ${sizeClass}`}>{children}</aside>
    </div>,
    document.body,
  );
}
