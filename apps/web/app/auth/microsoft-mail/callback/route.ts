import type { NextRequest } from "next/server";
import { proxyOidcRoute } from "../../_proxy";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return proxyOidcRoute(
    request,
    "/v1/settings/microsoft-mail/oauth/callback",
    `/settings?tab=microsoft-mail&ms_mail_error=${encodeURIComponent("后端邮件授权服务暂不可用，请稍后重试")}`,
  );
}
