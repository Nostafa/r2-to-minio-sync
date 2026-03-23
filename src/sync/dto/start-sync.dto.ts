import {
  IsOptional,
  IsArray,
  IsString,
  IsInt,
  Min,
  Max,
  IsBoolean,
} from 'class-validator';
import { Type } from 'class-transformer';

export class StartSyncDto {
  @IsOptional()
  @IsString()
  prefix?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  extensions?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  concurrency?: number = 20;

  /** When true, only list R2 objects and return preview (no job created, no sync). */
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  dryRun?: boolean;
}
