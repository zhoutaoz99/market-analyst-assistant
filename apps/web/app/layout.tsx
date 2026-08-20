import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "澄明 · 市场分析助手",
  description: "微信公众号市场情报控制台",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}

