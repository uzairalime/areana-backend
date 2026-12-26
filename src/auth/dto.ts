import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RequestOtpDto {
  @ApiProperty({ example: 'player@example.com' })
  @IsEmail()
  email: string;
}

export class VerifyOtpDto {
  @ApiProperty({ example: 'player@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '482913' })
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;

  // Optional legacy signup fields. New clients complete the profile after verification.
  @ApiPropertyOptional({ example: 'Ahmed Khan' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: '03001234567' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ example: 'Lahore' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'AREANA-X7K2P9', description: "Referrer's code" })
  @IsOptional()
  @IsString()
  referralCode?: string;
}

export class CompleteProfileDto {
  @ApiProperty({ example: 'Ahmed Khan' })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'name must not be blank' })
  name: string;

  @ApiProperty({ example: '03001234567' })
  @IsString()
  @Matches(/^\+?[0-9\s\-()]+$/, { message: 'Phone number is not valid' })
  @Matches(/\d/, { message: 'Phone number is not valid' })
  phone: string;

  @ApiPropertyOptional({ example: 'Lahore' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'AREANA-X7K2P9' })
  @IsOptional()
  @IsString()
  referralCode?: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  refreshToken: string;
}

export class LogoutDto extends RefreshDto {
  // Round 4, P-S9: the client passes its own push token so sign-out
  // also kills the push channel on that device (a shared/sold device
  // kept receiving booking notices after sign-out). Optional — old
  // clients that omit it keep the previous session-only behaviour.
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  deviceToken?: string;
}

export class OwnerRegisterDto {
  @ApiProperty({ example: 'owner@arena.pk' })
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @Length(8, 100)
  password: string;

  @ApiProperty({ example: 'Arena Owner' })
  @IsString()
  name: string;

  @ApiPropertyOptional({ example: '03001234567' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ example: 'Johar Town Arena' })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  arenaName?: string;

  @ApiPropertyOptional({
    example: [{ name: 'Court 1', sport: 'Padel' }],
    description: 'Courts typed at registration, stored for first-time setup.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OwnerRegisterCourtDto)
  courts?: OwnerRegisterCourtDto[];
}

export class OwnerRegisterCourtDto {
  @ApiProperty({ example: 'Court 1' })
  @IsString()
  @Length(1, 80)
  name: string;

  @ApiProperty({ example: 'Padel' })
  @IsString()
  @Length(1, 40)
  sport: string;
}

export class ShopRegisterDto {
  @ApiProperty({ example: 'shop@arena.pk' })
  @IsEmail()
  email: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @Length(8, 100)
  password: string;

  @ApiProperty({ example: 'Shop Owner' })
  @IsString()
  name: string;

  @ApiProperty({ example: 'City Sports' })
  @IsString()
  @Length(1, 120)
  shopName: string;

  @ApiPropertyOptional({ example: '03001234567' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ example: 'Lahore' })
  @IsOptional()
  @IsString()
  city?: string;
}

export class StaffLoginDto {
  @ApiProperty({ example: 'owner@arena.pk' })
  @IsEmail()
  email: string;

  @ApiProperty()
  @IsString()
  password: string;
}

export class SocialLoginDto {
  @ApiProperty({ enum: ['google', 'apple'] })
  @IsString()
  @Matches(/^(google|apple)$/, { message: 'provider must be google or apple' })
  provider: 'google' | 'apple';

  @ApiProperty({ description: 'Google ID token or Apple identity token' })
  @IsString()
  @IsNotEmpty()
  idToken: string;

  @ApiPropertyOptional({
    example: 'Ahmed Khan',
    description: 'Apple only shares the name on the first authorization',
  })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'AREANA-X7K2P9' })
  @IsOptional()
  @IsString()
  referralCode?: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  currentPassword: string;

  @ApiProperty({ minLength: 8, maxLength: 72 })
  @IsString()
  @Length(8, 72)
  newPassword: string;
}
