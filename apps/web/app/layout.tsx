import type { Metadata } from "next";
import { ConfirmProvider } from "./components/ui/ConfirmDialog";
import { ToastProvider } from "./components/ui/ToastProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Wec-Work · 市场情报分析台",
  description: "Wec-Work 市场分析 · 微信公众号市场情报工作台",
  icons: { icon: "/wec-work-mark.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
