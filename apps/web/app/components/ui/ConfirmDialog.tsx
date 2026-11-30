"use client";

import { createContext, useCallback, useContext, useRef, useState } from "react";
import { Modal } from "./Modal";

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmContextValue {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextValue>({
  confirm: async () => false,
});

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback((next: ConfirmOptions) => {
    if (resolver.current) resolver.current(false);
    setOptions(next);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const finish = useCallback((result: boolean) => {
    setOptions(null);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(result);
  }, []);

  return (
    <ConfirmContext.Provider value={{ confirm }}>
      {children}
      {options && (
        <Modal
          title={options.title}
          dangerTitle={options.danger}
          onClose={() => finish(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => finish(false)}>
                {options.cancelLabel ?? "取消"}
              </button>
              <button
                type="button"
                className={`btn ${options.danger ? "btn-danger" : "btn-primary"}`}
                onClick={() => finish(true)}
                autoFocus
              >
                {options.confirmLabel ?? (options.danger ? "确认永久删除" : "确认")}
              </button>
            </>
          )}
        >
          <p style={{ margin: 0, color: "var(--ink-2)", lineHeight: 1.7 }}>{options.description}</p>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  return useContext(ConfirmContext);
}
