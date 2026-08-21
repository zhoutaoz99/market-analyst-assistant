import { BadGatewayException, BadRequestException, Injectable } from "@nestjs/common";
import { SettingsService } from "../settings/settings.service";

@Injectable()
export class LlmService {
  constructor(private readonly settings: SettingsService) {}

  async complete(systemPrompt: string, userPrompt: string) {
    const config = await this.settings.get("llm");
    if (!config.apiKey) throw new BadRequestException("请先在控制台配置 LLM API Key");
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: config.temperature,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(120000),
      });
    } catch (error) {
      throw new BadGatewayException(`LLM 连接失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    if (!response.ok) throw new BadGatewayException(`LLM HTTP ${response.status}: ${text.slice(0, 500)}`);
    try {
      const body = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> };
      const content = body.choices?.[0]?.message?.content?.trim();
      if (!content) throw new Error("empty completion");
      return { content, model: config.model };
    } catch {
      throw new BadGatewayException("LLM 未返回有效的总结内容");
    }
  }

  async test() {
    const result = await this.complete("你是连通性测试助手，只返回一句简短中文。", "请回复：市场分析助手连接成功。");
    return { status: "ok", message: result.content, model: result.model };
  }
}
