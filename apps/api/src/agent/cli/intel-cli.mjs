#!/usr/bin/env node
import http from "node:http";

const socketPath = process.env.INTEL_BRIDGE_SOCK;
const token = process.env.INTEL_BRIDGE_TOKEN;

if (!socketPath || !token) {
  process.stderr.write("intel CLI 只能在受控 Agent 会话沙箱内调用\n");
  process.exit(1);
}

const payload = JSON.stringify({ argv: process.argv.slice(2) });

const req = http.request(
  {
    socketPath,
    path: "/rpc",
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
      Authorization: `Bearer ${token}`,
    },
  },
  (res) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.ok) {
          process.stderr.write(`${parsed.error || "执行失败"}\n`);
          process.exit(1);
        }
        const output = parsed.result?.output ?? "";
        if (output) {
          process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
        }
        process.exit(0);
      } catch {
        process.stderr.write(`${raw || "无法解析 bridge 响应"}\n`);
        process.exit(1);
      }
    });
  },
);

req.on("error", (error) => {
  process.stderr.write(`连接 intel bridge 失败：${error.message}\n`);
  process.exit(1);
});

req.write(payload);
req.end();
