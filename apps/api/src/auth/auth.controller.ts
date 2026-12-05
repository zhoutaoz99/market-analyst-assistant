import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { SettingsService } from "../settings/settings.service";
import {
  PERMISSION_DEFINITIONS,
  ROLE_DEFAULT_PERMISSIONS,
  TENANT_HEADER_NAME,
} from "../tenants/tenant.types";
import { TenantsService } from "../tenants/tenants.service";
import { AuthAuditService } from "./auth.audit.service";
import {
  extractRequestMeta,
  firstHeaderValue,
  OIDC_TX_COOKIE_NAME,
  parseCookieHeader,
  serializeCookie,
  SESSION_COOKIE_NAME,
  shouldUseSecureCookie,
} from "./auth.crypto";
import { CurrentAuth, Public, Roles, SkipTenantScope } from "./auth.decorators";
import { ChangeOwnPasswordDto, LocalLoginDto, LogoutDto, SetupAdminDto } from "./auth.dto";
import { AuthRateLimiter } from "./auth.rate-limiter";
import { AuthService } from "./auth.service";
import { AuthenticatedSession, RequestWithAuth } from "./auth.types";
import { OidcFlowError, OidcService } from "./oidc.service";

interface ExpressLikeResponse {
  status(code: number): ExpressLikeResponse;
  setHeader(name: string, value: string): void;
  append(name: string, value: string): void;
  redirect(status: number, url: string): void;
}

@SkipTenantScope()
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly oidc: OidcService,
    private readonly settings: SettingsService,
    private readonly audit: AuthAuditService,
    private readonly rateLimiter: AuthRateLimiter,
    @Optional() private readonly tenants?: TenantsService,
  ) {}

  @Public()
  @Get("status")
  async status(@Res({ passthrough: true }) res: ExpressLikeResponse) {
    setNoStoreHeaders(res);
    return this.auth.getPublicStatus();
  }

  @Public()
  @Post("setup")
  async setup(
    @Body() dto: SetupAdminDto,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    const meta = extractRequestMeta(req);
    this.rateLimiter.assertAllowed(`setup:${meta.ipAddress ?? "unknown"}`, 10, 5 * 60_000);
    const { user, session } = await this.auth.setupInitialAdmin(dto, meta);
    res.append(
      "Set-Cookie",
      serializeCookie(SESSION_COOKIE_NAME, session.token, {
        httpOnly: true,
        sameSite: "Lax",
        secure: shouldUseSecureCookie(req),
        maxAge: session.ttlSeconds,
      }),
    );
    return {
      user,
      session: {
        id: session.sessionId,
        authMethod: "local",
        expiresAt: session.expiresAt,
      },
    };
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post("login")
  async login(
    @Body() dto: LocalLoginDto,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    const meta = extractRequestMeta(req);
    this.rateLimiter.assertAllowed(
      `login:${meta.ipAddress ?? "unknown"}`,
      20,
      5 * 60_000,
      "登录尝试过于频繁，请稍后再试",
    );
    const { user, session } = await this.auth.loginLocal(dto.identifier, dto.password, meta);
    res.append(
      "Set-Cookie",
      serializeCookie(SESSION_COOKIE_NAME, session.token, {
        httpOnly: true,
        sameSite: "Lax",
        secure: shouldUseSecureCookie(req),
        maxAge: session.ttlSeconds,
      }),
    );
    return {
      user,
      session: {
        id: session.sessionId,
        authMethod: "local",
        expiresAt: session.expiresAt,
      },
    };
  }

  @Get("me")
  async me(
    @CurrentAuth() auth: AuthenticatedSession,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    const [status, oidc] = await Promise.all([
      this.auth.getPublicStatus(),
      this.settings.get("oidc"),
    ]);

    let currentTenant = null;
    let membership = null;
    let permissions: string[] = [];
    let tenants: Awaited<ReturnType<TenantsService["listUserTenants"]>> = [];

    if (this.tenants) {
      const headerTenantId = firstHeaderValue(req.headers[TENANT_HEADER_NAME]).trim() || null;
      let ctx = null;
      if (headerTenantId) {
        try {
          ctx = await this.tenants.resolveTenantContext(auth.user.id, headerTenantId, auth.activeTenantId);
        } catch {
          ctx = null;
        }
      }
      if (!ctx) {
        ctx = await this.tenants.resolveTenantContext(auth.user.id, null, auth.activeTenantId);
      }
      if (!ctx) {
        const ensured = await this.tenants.ensurePersonalTenantAndRedeemInvitations(auth.user);
        ctx = await this.tenants.resolveTenantContext(auth.user.id, null, ensured.activeTenantId);
      }
      tenants = await this.tenants.listUserTenants(auth.user.id);
      if (ctx) {
        currentTenant = ctx.tenant;
        membership = ctx.membership;
        permissions = ctx.permissions;
      }
    }

    return {
      user: auth.user,
      session: {
        id: auth.sessionId,
        authMethod: auth.authMethod,
        employeeNo: auth.employeeNo,
        activeTenantId: currentTenant?.id ?? auth.activeTenantId,
        expiresAt: auth.expiresAt,
        createdAt: auth.createdAt,
      },
      currentTenant,
      membership,
      permissions,
      tenants,
      permissionDefinitions: PERMISSION_DEFINITIONS,
      roleDefaults: ROLE_DEFAULT_PERMISSIONS,
      capabilities: {
        oidcEnabled: status.oidc.enabled,
        localLoginEnabled: status.localLoginEnabled,
        canGlobalLogout: Boolean(oidc.enabled && oidc.issuer && auth.authMethod === "wec_work"),
      },
    };
  }

  @HttpCode(HttpStatus.OK)
  @Post("change-password")
  async changePassword(
    @CurrentAuth() auth: AuthenticatedSession,
    @Body() dto: ChangeOwnPasswordDto,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    return this.auth.changeOwnPassword(auth.user.id, dto, auth.sessionId, extractRequestMeta(req));
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post("logout")
  async logout(
    @Body() dto: LogoutDto,
    @Req() req: RequestWithAuth,
    @Res({ passthrough: true }) res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    assertCsrfSafe(req);
    const mode = dto?.mode === "global" ? "global" : "local";
    const meta = extractRequestMeta(req);
    const cookies = parseCookieHeader(req.headers.cookie);
    const revoked = await this.auth.revokeSessionByToken(cookies[SESSION_COOKIE_NAME]);

    res.append(
      "Set-Cookie",
      serializeCookie(SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "Lax",
        secure: shouldUseSecureCookie(req),
        maxAge: 0,
      }),
    );

    await this.audit.record({
      eventType: mode === "global" ? "logout.global" : "logout.local",
      userId: revoked?.userId ?? null,
      employeeNo: revoked?.employeeNo ?? null,
      oidcSub: revoked?.oidcSub ?? null,
      meta,
      detail: { mode, hadActiveSession: Boolean(revoked) },
    });

    if (mode === "global") {
      const globalUrl = await this.oidc.buildGlobalLogoutUrl(revoked?.idTokenHint ?? null);
      if (globalUrl) {
        return { ok: true, mode: "global", redirectUrl: globalUrl };
      }
    }

    return { ok: true, mode: "local", redirectUrl: "/login?logged_out=1" };
  }

  @Public()
  @Get("oidc/login")
  async oidcLogin(
    @Query("return_to") returnTo: string | undefined,
    @Req() req: RequestWithAuth,
    @Res() res: ExpressLikeResponse,
  ) {
    setNoStoreHeaders(res);
    res.setHeader("Referrer-Policy", "no-referrer");
    const meta = extractRequestMeta(req);
    try {
      this.rateLimiter.assertAllowed(
        `oidc-login:${meta.ipAddress ?? "unknown"}`,
        30,
        5 * 60_000,
        "统一认证请求过于频繁，请稍后重试",
      );
      const { authorizeUrl, browserNonce } = await this.oidc.startAuthorization(returnTo, meta);
      res.append(
        "Set-Cookie",
        serializeCookie(OIDC_TX_COOKIE_NAME, browserNonce, {
          httpOnly: true,
          sameSite: "Lax",
          secure: shouldUseSecureCookie(req),
          maxAge: 600,
        }),
      );
      res.redirect(302, authorizeUrl);
    } catch (error) {
      const message =
        error instanceof OidcFlowError
          ? error.userMessage
          : error instanceof Error
            ? error.message
            : "无法发起 wec-work 统一认证登录";
      res.redirect(302, `/login?auth_error=${encodeURIComponent(message)}`);
    }
  }

  @Public()
  @Get("oidc/callback")
  async oidcCallback(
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
    const meta = extractRequestMeta(req);
    const cookies = parseCookieHeader(req.headers.cookie);
    const browserNonce = cookies[OIDC_TX_COOKIE_NAME];

    // Always clear the one-time OIDC transaction cookie
    res.append(
      "Set-Cookie",
      serializeCookie(OIDC_TX_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "Lax",
        secure,
        maxAge: 0,
      }),
    );

    try {
      this.rateLimiter.assertAllowed(
        `oidc-callback:${meta.ipAddress ?? "unknown"}`,
        30,
        5 * 60_000,
        "回调请求过于频繁，请稍后重试",
      );
      const result = await this.oidc.handleCallback({
        code,
        state,
        error: errorParam,
        errorDescription,
        browserNonce,
        meta,
      });
      res.append(
        "Set-Cookie",
        serializeCookie(SESSION_COOKIE_NAME, result.session.token, {
          httpOnly: true,
          sameSite: "Lax",
          secure,
          maxAge: result.session.ttlSeconds,
        }),
      );
      res.redirect(302, result.returnTo);
    } catch (error) {
      const message =
        error instanceof OidcFlowError
          ? error.userMessage
          : error instanceof Error
            ? error.message
            : "统一认证登录失败，请重试";
      res.redirect(302, `/login?auth_error=${encodeURIComponent(message)}`);
    }
  }

  @Roles("admin")
  @Get("audit-logs")
  auditLogs(
    @Query("limit") limit?: string,
    @Query("event_type") eventType?: string,
  ) {
    return this.audit.list(Number(limit ?? 80), eventType);
  }
}

function setNoStoreHeaders(res: ExpressLikeResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
}

function assertCsrfSafe(req: RequestWithAuth) {
  const requestedWith = firstHeaderValue(req.headers["x-requested-with"]).trim().toLowerCase();
  if (requestedWith === "fetch" || requestedWith === "xmlhttprequest") {
    return;
  }
  const origin = firstHeaderValue(req.headers.origin).trim();
  if (origin) {
    const allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:3030")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const forwardedHost = firstHeaderValue(req.headers["x-forwarded-host"]).split(",")[0]?.trim();
    const host = forwardedHost || firstHeaderValue(req.headers.host).trim();
    try {
      const originUrl = new URL(origin);
      if (allowedOrigins.includes(origin) || (host && originUrl.host === host)) {
        return;
      }
    } catch {
      // fall through to reject
    }
  }
  throw new ForbiddenException("缺少有效的 CSRF 校验头，请从应用页面执行登出操作");
}
