import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { UserRole } from "./auth.types";

export class SetupAdminDto {
  @IsString()
  @MinLength(2, { message: "用户名至少需要 2 个字符" })
  @MaxLength(64, { message: "用户名不能超过 64 个字符" })
  username!: string;

  @IsString()
  @MinLength(1, { message: "请输入显示名称" })
  @MaxLength(80, { message: "显示名称不能超过 80 个字符" })
  displayName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @IsString()
  @MinLength(8, { message: "密码至少需要 8 位字符" })
  @MaxLength(128, { message: "密码不能超过 128 位字符" })
  password!: string;
}

export class LocalLoginDto {
  @IsString()
  @MinLength(1, { message: "请输入用户名或 OA 工号" })
  @MaxLength(128)
  identifier!: string;

  @IsString()
  @MinLength(1, { message: "请输入密码" })
  @MaxLength(128)
  password!: string;
}

export class LogoutDto {
  @IsOptional()
  @IsIn(["local", "global"])
  mode?: "local" | "global";
}

export class ChangeOwnPasswordDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;

  @IsString()
  @MinLength(8, { message: "新密码至少需要 8 位字符" })
  @MaxLength(128, { message: "新密码不能超过 128 位字符" })
  newPassword!: string;
}

export class CreateUserDto {
  @IsString()
  @MinLength(2, { message: "用户名至少需要 2 个字符" })
  @MaxLength(64, { message: "用户名不能超过 64 个字符" })
  username!: string;

  @IsString()
  @MinLength(1, { message: "请输入显示名称" })
  @MaxLength(80, { message: "显示名称不能超过 80 个字符" })
  displayName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  department?: string;

  @IsOptional()
  @IsIn(["admin", "user"])
  role?: UserRole;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @MinLength(1, { message: "显示名称不能为空" })
  @MaxLength(80)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  employeeNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  department?: string;

  @IsOptional()
  @IsIn(["admin", "user"])
  role?: UserRole;

  @IsOptional()
  @IsBoolean()
  disabled?: boolean;
}

export class ResetUserPasswordDto {
  @IsString()
  @MinLength(8, { message: "新密码至少需要 8 位字符" })
  @MaxLength(128, { message: "新密码不能超过 128 位字符" })
  password!: string;
}
