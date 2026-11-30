"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "./Icons";
import { registerEscapeHandler } from "./overlayStack";

interface ModalProps {
  title: string;
  dangerTitle?: boolean;
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export function Modal({ title, dangerTitle, wide, onClose, children, footer }: ModalProps) {
  useEffect(() => registerEscapeHandler(onClose), [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`modal-panel ${wide ? "wide" : ""}`}>
        <div className="modal-head">
          <h3 style={dangerTitle ? { color: "var(--crimson)" } : undefined}>{title}</h3>
          <button type="button" className="icon-btn" aria-label="关闭弹窗" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
