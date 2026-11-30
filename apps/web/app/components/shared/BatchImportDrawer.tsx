"use client";

import { FormEvent, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useAppShell } from "../layout/AppContext";
import { Drawer } from "../ui/Drawer";
import { CloseIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

interface BatchImportResult {
  total: number;
  succeeded: number;
  failed: number;
  results: Array<
    | {
        url: string;
        success: true;
        outcome: "created" | "updated" | "duplicated";
        fetch_method: "http" | "browser";
        summary_generation: "ready" | "failed" | "stale";
        document: { id: string; title: string; source_name: string };
      }
    | {
        url: string;
        success: false;
        status_code: number;
        error: string;
      }
  >;
}

export function BatchImportDrawer({ onClose }: { onClose: () => void }) {
  const { toast } = useToast();
  const { bumpDataVersion, refreshShell, openArticleReader } = useAppShell();

  const [rawUrls, setRawUrls] = useState("");
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<BatchImportResult | null>(null);
  const [error, setError] = useState("");

  const parsedUrls = useMemo(
    () => Array.from(new Set(rawUrls.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean))),
    [rawUrls],
  );

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!parsedUrls.length || importing) return;
    if (parsedUrls.length > 50) {
      setError("单批最多支持导入 50 篇文章，请拆分后提交。");
      return;
    }

    setImporting(true);
    setError("");
    setResult(null);
    try {
      const response = await api<BatchImportResult>("/v1/documents/import/batch", {
        method: "POST",
        body: JSON.stringify({ urls: parsedUrls }),
      });
      setResult(response);
      const failures = response.results.filter((item) => !item.success);
      if (response.failed > 0) {
        setRawUrls(failures.map((item) => item.url).join("\n"));
        toast(`导入完成：成功 ${response.succeeded} 篇，失败 ${response.failed} 篇（失败链接已保留）`, "warn");
      } else {
        setRawUrls("");
        toast(`批量导入完成，共成功处理 ${response.succeeded} 篇文章`);
      }
      bumpDataVersion();
      refreshShell();
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      toast(message, "error");
    } finally {
      setImporting(false);
    }
  }

  return (
    <Drawer ariaLabel="批量导入公众号历史文章" size="narrow" onClose={onClose}>
      <header className="reader-head">
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>批量导入公众号历史文章</h3>
          <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
            HTTP 优先 + Playwright 自动回退 · 自动去重入库并生成 AI 摘要
          </span>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭导入抽屉">
          <CloseIcon />
        </button>
      </header>

      <form
        onSubmit={(event) => void handleSubmit(event)}
        style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}
      >
        <div className="modal-body" style={{ flex: 1 }}>
          <div>
            <label className="field-label" htmlFor="batch-import-urls">
              <span>文章链接（每行一条，单批最多 50 篇）</span>
              <span className={`badge ${parsedUrls.length > 50 ? "badge-crimson" : "badge-neutral"} num`}>
                已识别 {parsedUrls.length} / 50
              </span>
            </label>
            <textarea
              id="batch-import-urls"
              className="textarea"
              rows={9}
              required
              disabled={importing}
              value={rawUrls}
              onChange={(event) => setRawUrls(event.target.value)}
              placeholder={"https://mp.weixin.qq.com/s/xxxxxxxx\nhttps://mp.weixin.qq.com/s/yyyyyyyy"}
            />
          </div>

          <div
            style={{
              padding: "12px 14px",
              borderRadius: 10,
              background: "var(--surface-subtle)",
              border: "1px solid var(--border)",
              fontSize: 13,
              color: "var(--ink-2)",
              lineHeight: 1.65,
            }}
          >
            <strong>使用说明：</strong>仅支持公开可访问的 <code>mp.weixin.qq.com</code> 文章链接。系统会自动按公众号归档并执行全局去重；若部分链接失败，失败链接会自动保留在输入框中以便直接重试。
          </div>

          {error && <div className="inline-alert error">{error}</div>}

          {result && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className={`inline-alert ${result.failed ? "warn" : "ok"}`}>
                <span>
                  处理结果：共 {result.total} 篇 · 成功 {result.succeeded} 篇
                  {result.failed > 0 ? ` · 失败 ${result.failed} 篇` : ""}
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {result.results.map((item, idx) => (
                  <div
                    key={`${item.url}-${idx}`}
                    style={{
                      padding: "9px 11px",
                      borderRadius: 8,
                      border: `1px solid ${item.success ? "var(--border)" : "var(--crimson-border)"}`,
                      background: item.success ? "var(--surface)" : "var(--crimson-bg)",
                      fontSize: 12.5,
                    }}
                  >
                    {item.success ? (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {item.document.title}
                          </strong>
                          <span style={{ color: "var(--ink-3)" }}>
                            {item.document.source_name} · {item.outcome === "created" ? "新增入库" : item.outcome === "updated" ? "内容已更新" : "已存在去重"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-soft btn-xs"
                          onClick={() => {
                            onClose();
                            openArticleReader(item.document.id);
                          }}
                        >
                          阅读
                        </button>
                      </div>
                    ) : (
                      <div>
                        <strong style={{ color: "var(--crimson)", display: "block", wordBreak: "break-all" }}>
                          {item.url}
                        </strong>
                        <span style={{ color: "var(--crimson)" }}>{item.error}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            关闭
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={importing || parsedUrls.length === 0 || parsedUrls.length > 50}
          >
            {importing ? "正在解析入库…" : `开始解析入库${parsedUrls.length ? ` (${parsedUrls.length})` : ""}`}
          </button>
        </div>
      </form>
    </Drawer>
  );
}
