import type { NextRequest } from "next/server";

export async function proxyOidcRoute(
  request: NextRequest,
  backendPath: string,
  fallbackLocation = `/login?auth_error=${encodeURIComponent("后端认证服务暂不可用，请稍后重试")}`,
): Promise<Response> {
  const apiBase = (process.env.API_INTERNAL_URL ?? "http://localhost:3031").replace(/\/+$/, "");
  const targetUrl = `${apiBase}${backendPath}${request.nextUrl.search}`;

  const forwardHeaders = new Headers();
  const cookie = request.headers.get("cookie");
  if (cookie) forwardHeaders.set("cookie", cookie);
  const userAgent = request.headers.get("user-agent");
  if (userAgent) forwardHeaders.set("user-agent", userAgent);
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) forwardHeaders.set("x-forwarded-for", forwardedFor);
  const forwardedProto =
    request.headers.get("x-forwarded-proto") ||
    request.nextUrl.protocol.replace(/:$/, "");
  if (forwardedProto) forwardHeaders.set("x-forwarded-proto", forwardedProto);
  const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (forwardedHost) forwardHeaders.set("x-forwarded-host", forwardedHost);

  try {
    const upstream = await fetch(targetUrl, {
      method: "GET",
      headers: forwardHeaders,
      redirect: "manual",
      cache: "no-store",
    });

    const responseHeaders = new Headers();
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("Pragma", "no-cache");
    responseHeaders.set("Referrer-Policy", "no-referrer");

    const location = upstream.headers.get("location");
    if (location) {
      responseHeaders.set("Location", location);
    }

    const setCookies =
      typeof upstream.headers.getSetCookie === "function"
        ? upstream.headers.getSetCookie()
        : [];
    for (const item of setCookies) {
      responseHeaders.append("Set-Cookie", item);
    }

    if (upstream.status >= 300 && upstream.status < 400 && location) {
      return new Response(null, { status: upstream.status, headers: responseHeaders });
    }

    const contentType = upstream.headers.get("content-type");
    if (contentType) responseHeaders.set("Content-Type", contentType);
    const body = await upstream.text();
    return new Response(body, { status: upstream.status, headers: responseHeaders });
  } catch {
    const fallbackHeaders = new Headers({
      Location: fallbackLocation,
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    });
    return new Response(null, { status: 302, headers: fallbackHeaders });
  }
}
