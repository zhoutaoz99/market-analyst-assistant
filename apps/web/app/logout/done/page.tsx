"use client";

import Link from "next/link";
import { CheckIcon } from "../../components/ui/Icons";

export default function LogoutDonePage() {
  return (
    <div className="auth-page">
      <div className="auth-card" style={{ textAlign: "center" }}>
        <div
          style={{
            width: 52,
            height: 52,
            margin: "0 auto 14px",
            borderRadius: 14,
            background: "var(--emerald-bg)",
            color: "var(--emerald)",
            display: "grid",
            placeItems: "center",
          }}
        >
          <CheckIcon width={24} height={24} />
        </div>
        <h1 style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 700, color: "var(--ink)" }}>
          已退出所有 wec-work 系统
        </h1>
        <p style={{ margin: "0 0 22px", fontSize: 13.5, color: "var(--ink-3)", lineHeight: 1.65 }}>
          您在市场情报分析台及 wec-work 的登录状态均已清除。如需继续使用或切换其他账号，请重新登录。
        </p>
        <Link href="/login?logged_out=1" className="btn btn-primary auth-submit">
          返回登录页
        </Link>
      </div>
    </div>
  );
}
