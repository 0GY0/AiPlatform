import { useCallback, useState } from "react";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function useConfirm() {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setPending({ ...options, resolve });
      }),
    [],
  );

  const settle = (value: boolean) => {
    if (!pending) return;
    pending.resolve(value);
    setPending(null);
  };

  const dialog = pending ? (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="modal narrow">
        <header className="modal-head">
          <h2>{pending.title}</h2>
          <button className="icon-btn" onClick={() => settle(false)}>
            关闭
          </button>
        </header>
        <div className="modal-body">
          <p className="confirm-text">{pending.message}</p>
        </div>
        <footer className="modal-foot">
          <button className="btn ghost" onClick={() => settle(false)}>
            取消
          </button>
          <button
            className={pending.danger ? "btn danger" : "btn primary"}
            onClick={() => settle(true)}
          >
            {pending.confirmLabel ?? "确定"}
          </button>
        </footer>
      </div>
    </div>
  ) : null;

  return { confirm, dialog };
}
