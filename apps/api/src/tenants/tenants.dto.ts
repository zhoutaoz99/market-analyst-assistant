import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import type { CustomPermissionsPatch, TenantMemberStatus, TenantPermission } from "./tenant.types";

export class CreateTenantDto {
  @IsString()
  @MinLength(1, { message: "请输入工作空间名称" })
  @MaxLength(64, { message: "工作空间名称不能超过 64 个字符" })
  name!: string;
}

export class UpdateTenantDto {
  @IsString()
  @MinLength(1, { message: "请输入工作空间名称" })
  @MaxLength(64, { message: "工作空间名称不能超过 64 个字符" })
  name!: string;
}

export class SwitchTenantDto {
  @IsString()
  @MinLength(1, { message: "请指定要切换的工作空间" })
  @MaxLength(40)
  tenantId!: string;
}

export class TransferTenantDto {
  @IsString()
  @MinLength(1, { message: "请选择新的空间所有者" })
  @MaxLength(40)
  targetUserId!: string;
}

export class AddTenantMemberDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  userId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeNo?: string;

  @IsIn(["admin", "editor", "viewer"], { message: "角色仅支持 admin、editor 或 viewer" })
  role!: "admin" | "editor" | "viewer";

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: TenantPermission[];

  @IsOptional()
  @IsObject()
  customPermissions?: CustomPermissionsPatch | null;
}

export class UpdateTenantMemberDto {
  @IsOptional()
  @IsIn(["admin", "editor", "viewer"], { message: "角色仅支持 admin、editor 或 viewer" })
  role?: "admin" | "editor" | "viewer";

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: TenantPermission[];

  @IsOptional()
  @IsObject()
  customPermissions?: CustomPermissionsPatch | null;

  @IsOptional()
  @IsIn(["active", "disabled"])
  status?: TenantMemberStatus;
}

export class CreateTenantInvitationDto {
  @IsIn(["admin", "editor", "viewer"], { message: "角色仅支持 admin、editor 或 viewer" })
  role!: "admin" | "editor" | "viewer";

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: TenantPermission[];

  @IsOptional()
  @IsObject()
  customPermissions?: CustomPermissionsPatch | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  maxUses?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24 * 90)
  expiresInHours?: number;
}
