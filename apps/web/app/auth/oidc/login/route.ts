import type { NextRequest } from "next/server";
import { proxyOidcRoute } from "../../_proxy";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return proxyOidcRoute(request, "/v1/auth/oidc/login");
}
