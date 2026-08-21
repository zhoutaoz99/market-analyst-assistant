import { BadGatewayException, BadRequestException, Injectable } from "@nestjs/common";
import { SettingsService } from "../settings/settings.service";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface LlmChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: LlmToolCall[];
}

export interface LlmToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

@Injectable()
export class LlmService {
  constructor(private readonly settings: SettingsService) {}

  async complete(systemPrompt: string, userPrompt: string) {
    const result = await this.chat([
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ]);
    if (!result.content) throw new BadGatewayException("LLM 未返回有效的总结内容");
    return { content: result.content, model: result.model };
  }

  async chat(messages: LlmChatMessage[], tools?: LlmToolDefinition[]) {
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
          messages,
          ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
        }),
        signal: AbortSignal.timeout(120000),
      });
    } catch (error) {
      throw new BadGatewayException(`LLM 连接失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    if (!response.ok) throw new BadGatewayException(`LLM HTTP ${response.status}: ${text.slice(0, 500)}`);
    try {
      const body = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string | null; tool_calls?: LlmToolCall[] } }>;
      };
      const message = body.choices?.[0]?.message;
      const content = message?.content?.trim() || null;
      const toolCalls = message?.tool_calls ?? [];
      if (!content && !toolCalls.length) throw new Error("empty completion");
      return { content, toolCalls, model: config.model };
    } catch {
      throw new BadGatewayException("LLM 未返回有效的总结内容");
    }
  }

  async test() {
    const result = await this.complete("你是连通性测试助手，只返回一句简短中文。", "请回复：市场分析助手连接成功。");
    return { status: "ok", message: result.content, model: result.model };
  }
}
