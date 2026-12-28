import { EntranceMethod } from '@prisma/client';
import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class EntranceQrDto {
  @IsString()
  festivalId!: string;

  @IsString()
  code!: string;

  @IsOptional()
  @IsString()
  gate?: string;

  @IsOptional()
  @IsString()
  device?: string;

  @IsOptional()
  @IsUUID('4')
  operationId?: string;
}

export class EntranceNfcDto {
  @IsString()
  festivalId!: string;

  @IsString()
  uid!: string;

  @IsOptional()
  @IsString()
  gate?: string;

  @IsOptional()
  @IsString()
  device?: string;

  @IsOptional()
  @IsUUID('4')
  operationId?: string;
}

export class EntranceManualDto {
  @IsString()
  festivalId!: string;

  @IsString()
  query!: string;

  @IsOptional()
  @IsString()
  gate?: string;

  @IsOptional()
  @IsString()
  device?: string;

  @IsOptional()
  @IsUUID('4')
  operationId?: string;
}

export class SyncEntranceDto {
  @IsUUID('4')
  operationId!: string;

  @IsUUID()
  ticketId!: string;

  @IsEnum(EntranceMethod)
  method!: EntranceMethod;

  @IsISO8601({ strict: true })
  scannedAt!: string;

  @ValidateIf((dto: SyncEntranceDto) => dto.method === EntranceMethod.NFC)
  @IsUUID()
  wristbandId?: string;
}
