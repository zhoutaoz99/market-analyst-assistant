export interface WeRssSettings {
  baseUrl: string;
  apiBasePath: string;
  accessKey: string;
  secretKey: string;
  requestTimeoutMs: number;
}

export interface LlmSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxDocuments: number;
}

export interface DeliverySettings {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword: string;
  mailFrom: string;
  webhookUrl: string;
  webhookBearerToken: string;
}

