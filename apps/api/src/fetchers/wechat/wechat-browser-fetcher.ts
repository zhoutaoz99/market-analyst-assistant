import { Injectable } from "@nestjs/common";
import { chromium } from "playwright";

@Injectable()
export class WechatBrowserFetcher {
  async fetch(url: string) {
    const executablePath = process.env.WECHAT_PLAYWRIGHT_EXECUTABLE_PATH?.trim();
    const timeout = this.duration(process.env.WECHAT_BROWSER_TIMEOUT_MS, 30_000);
    const browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
    try {
      const context = await browser.newContext({
        locale: "zh-CN",
        userAgent: process.env.WECHAT_FETCH_USER_AGENT
          ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      });
      const page = await context.newPage();
      await page.route("**/*", async (route) => {
        const type = route.request().resourceType();
        if (["image", "media", "font", "stylesheet"].includes(type)) await route.abort();
        else await route.continue();
      });
      await page.goto(url, { waitUntil: "domcontentloaded", timeout });
      await page.waitForSelector("#js_content, .rich_media_content", {
        state: "attached",
        timeout: Math.min(10_000, timeout),
      }).catch(() => undefined);
      return await page.content();
    } finally {
      await browser.close();
    }
  }

  private duration(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(1_000, parsed) : fallback;
  }
}
