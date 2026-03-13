import { IsOptional, IsArray, IsString, IsInt, Min, Max } from 'class-validator';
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
}
