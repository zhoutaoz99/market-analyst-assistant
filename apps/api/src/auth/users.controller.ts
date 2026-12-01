import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { extractRequestMeta } from "./auth.crypto";
import { CurrentUser, Roles, SkipTenantScope } from "./auth.decorators";
import { CreateUserDto, ResetUserPasswordDto, UpdateUserDto } from "./auth.dto";
import { PublicUser, RequestWithAuth } from "./auth.types";
import { UsersService } from "./users.service";

@SkipTenantScope()
@Controller("users")
@Roles("admin")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(
    @Query("search") search?: string,
    @Query("role") role?: string,
    @Query("status") status?: string,
  ) {
    return this.users.listUsers({ search, role, status });
  }

  @Post()
  create(
    @Body() dto: CreateUserDto,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.users.createUser(dto, actor.id, extractRequestMeta(req));
  }

  @Patch(":id")
  update(
    @Param("id") id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.users.updateUser(id, dto, actor.id, extractRequestMeta(req));
  }

  @Post(":id/reset-password")
  resetPassword(
    @Param("id") id: string,
    @Body() dto: ResetUserPasswordDto,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.users.resetPassword(id, dto.password, actor.id, extractRequestMeta(req));
  }

  @Post(":id/revoke-sessions")
  revokeSessions(
    @Param("id") id: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.users.revokeSessions(id, actor.id, extractRequestMeta(req));
  }

  @Delete(":id")
  delete(
    @Param("id") id: string,
    @CurrentUser() actor: PublicUser,
    @Req() req: RequestWithAuth,
  ) {
    return this.users.deleteUser(id, actor.id, extractRequestMeta(req));
  }
}
