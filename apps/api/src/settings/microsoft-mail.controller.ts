import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import {
  extractRequestMeta,
  firstHeaderValue,
  MS_MAIL_TX_COOKIE_NAME,
  parseCookieHeader,
  serializeCookie,
  SESSION_COOKIE_NAME,
  shouldUseSecureCookie,
} from "../auth/auth.crypto";
import { CurrentUser, Public, Roles, SkipTenantScope } from "../auth/auth.decorators";
import { AuthService } from "../auth/auth.service";
import { PublicUser, RequestWithAuth } from "../auth/auth.types";
import { MicrosoftMailFlowError, MicrosoftMailService } from "./microsoft-mail.service";
import { TestMicrosoftMailDto, UpdateMicrosoftMailSettingsDto } from "./settings.dto";

interface ExpressLikeResponse {
  setHeader(name: string, value: string): void;
  append(name: string, value: string): void;
  redirect(status: number, url: string): void;
}

@SkipTenantScope()
@Controller("settings/microsoft-mail")
export class MicrosoftMailController {
  constructor(
    private readonly microsoftMail: MicrosoftMailService,
    private readonly auth: AuthService,
  ) {}

  @Get("summary")
  getSummary() {
    return this.microsoftMail.getChannelSummary();
  }

  @Roles("admin")
  @Get()
  getSettings() {
    return this.microsoftMail.getPublicSettings();
  }

  @Roles("admin")
  @Put()
  updateSettings(
    @Body() dto: UpdateMicrosoftMailSettingsDto,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.microsoftMail.updateSettings(dto, actor.id, extractRequestMeta(req));
  }

  @Roles("admin")
  @HttpCode(HttpStatus.OK)
  @Post("connect")
  async startConnect(
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    const { authorizeUrl, browserNonce } = await this.microsoftMail.startConnect(
      actor.id,
      deriveCallbackRedirectUri(req),
      extractRequestMeta(req),
    );
    res.append(
      "Set-Cookie",
      serializeCookie(MS_MAIL_TX_COOKIE_NAME, browserNonce, {
        httpOnly: true,
        sameSite: "Lax",
        secure: shouldUseSecureCookie(req),
        maxAge: 600,
      }),
    );
    return { authorizeUrl };
  }

  @Public()
  @Get("oauth/callback")
  async oauthCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") errorParam: string | undefined,
    @Query("error_description") errorDescription: string | undefined,
    @Req() req: RequestWithAuth,
    @Res() res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    res.setHeader("Referrer-Policy", "no-referrer");
    const secure = shouldUseSecureCookie(req);
    const cookies = parseCookieHeader(req.headers.cookie);
    const browserNonce = cookies[MS_MAIL_TX_COOKIE_NAME];

    // Always clear one-time OAuth transaction cookie.
    res.append(
      "Set-Cookie",
      serializeCookie(MS_MAIL_TX_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "Lax",
        secure,
        maxAge: 0,
      }),
    );

    const session = await this.auth.resolveSession(cookies[SESSION_COOKIE_NAME]);
    if (!session) {
      res.redirect(
        302,
        `/login?auth_error=${encodeURIComponent("登录状态已失效，请重新登录后再绑定微软发件账号")}`,
      );
      return;
    }
    if (!(session.user.isPlatformAdmin || session.user.role === "admin")) {
      res.redirect(
        302,
        `/settings?ms_mail_error=${encodeURIComponent("仅平台超级管理员可授权绑定微软统一发件账号")}`,
      );
      return;
    }

    try {
      const result = await this.microsoftMail.handleCallback({
        code,
        state,
        error: errorParam,
        errorDescription,
        browserNonce,
        actorUserId: session.user.id,
        meta: extractRequestMeta(req),
      });
      res.redirect(
        302,
        `/settings?tab=microsoft-mail&ms_mail_status=connected&ms_mail_email=${encodeURIComponent(result.connectedEmail)}`,
      );
    } catch (error) {
      const message =
        error instanceof MicrosoftMailFlowError
          ? error.userMessage
          : error instanceof Error
            ? error.message
            : "微软发件账号授权失败，请重试";
      res.redirect(
        302,
        `/settings?tab=microsoft-mail&ms_mail_error=${encodeURIComponent(message)}`,
      );
    }
  }

  @Roles("admin")
  @Delete("connection")
  disconnect(@CurrentUser() actor: PublicUser, @Req() req: RequestWithAuth) {
    return this.microsoftMail.disconnect(actor.id, extractRequestMeta(req));
  }

  @Roles("admin")
  @HttpCode(HttpStatus.OK)
  @Post("test")
  testMail(@Body() dto: TestMicrosoftMailDto, @CurrentUser() actor: PublicUser) {
    return this.microsoftMail.sendTestEmail(dto?.to, actor);
  }
}

function setNoStoreHeaders(res: ExpressLikeResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
}

function deriveCallbackRedirectUri(req: RequestWithAuth): string {
  const path = "/auth/microsoft-mail/callback";
  const originHeader = firstHeaderValue(req.headers.origin).trim();
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return `${parsed.origin}${path}`;
      }
    } catch {
      // ignore invalid origin header
    }
  }
  const forwardedHost = firstHeaderValue(req.headers["x-forwarded-host"]).split(",")[0]?.trim();
  const host = forwardedHost || firstHeaderValue(req.headers.host).trim();
  if (host) {
    const forwardedProto = firstHeaderValue(req.headers["x-forwarded-proto"])
      .split(",")[0]
      ?.trim()
      .toLowerCase();
    const proto =
      forwardedProto === "https" || forwardedProto === "http"
        ? forwardedProto
        : req.secure || req.protocol === "https"
          ? "https"
          : "http";
    return `${proto}://${host}${path}`;
  }
  const corsFirst = (process.env.CORS_ORIGIN ?? "http://localhost:3030")
    .split(",")[0]
    ?.trim()
    .replace(/\/+$/, "");
  return `${corsFirst || "http://localhost:3030"}${path}`;
}
