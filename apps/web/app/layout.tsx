import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Wec-Work · 市场分析",
  description: "Wec-Work 市场分析 · 微信公众号市场情报控制台",
  icons: { icon: "/wec-work-mark.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

