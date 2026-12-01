import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class QueryVenuesDto {
  @ApiPropertyOptional({ example: 'Lahore' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'Football' })
  @IsOptional()
  @IsString()
  sport?: string;

  @ApiPropertyOptional({
    example: 'Football,Hockey',
    description: 'Comma-separated sports. A venue matches when one bookable court is any of these. Wins over sport.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(240)
  sports?: string;

  @ApiPropertyOptional({
    example: 'Parking,Floodlights',
    description: 'Comma-separated catalog amenities. A venue must have every one.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  amenities?: string;

  @ApiPropertyOptional({ example: 'turf' })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({ example: 'AstroTurf', description: 'Court surface (matches an active court)' })
  @IsOptional()
  @IsString()
  surface?: string;

  @ApiPropertyOptional({
    default: 'all',
    description:
      'Listing scope. `all` (the default) returns every approved venue. Any other value is a sport name. An explicit `sport` wins when both are set.',
    example: 'all',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  type?: string;

  @ApiPropertyOptional({ example: 2000, description: 'Minimum hourly rate (PKR), inclusive' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minPrice?: number;

  @ApiPropertyOptional({ example: 8000, description: 'Maximum hourly rate (PKR), inclusive' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxPrice?: number;

  @ApiPropertyOptional({ enum: ['rating', 'price_asc', 'price_desc', 'name', 'distance', 'newest'], default: 'rating' })
  @IsOptional()
  @IsString()
  @IsIn(['rating', 'price_asc', 'price_desc', 'name', 'distance', 'newest'])
  sort?: string;

  @ApiPropertyOptional({ example: 31.5204, description: 'Reference latitude for distance sort + distanceKm. Must be sent together with lng.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({ example: 74.3587, description: 'Reference longitude for distance sort + distanceKm. Must be sent together with lat.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng?: number;

  @ApiPropertyOptional({
    example: 50,
    description: 'Inclusive km radius around lat/lng. Requires lat and lng. Typical Explore search is 50.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(200)
  radiusKm?: number;

  @ApiPropertyOptional({ example: 31.4, description: 'Map viewport south. Send all four box edges together.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  minLat?: number;

  @ApiPropertyOptional({ example: 31.7, description: 'Map viewport north. Send all four box edges together.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  maxLat?: number;

  @ApiPropertyOptional({ example: 74.2, description: 'Map viewport west. Send all four box edges together.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  minLng?: number;

  @ApiPropertyOptional({ example: 74.5, description: 'Map viewport east. Send all four box edges together.' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  maxLng?: number;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export const VENUE_REPORT_CATEGORIES = [
  'fake_listing',
  'wrong_info',
  'closed',
  'misconduct',
  'unsafe',
  'other',
] as const;

export class ReportVenueDto {
  @IsIn(VENUE_REPORT_CATEGORIES)
  category!: (typeof VENUE_REPORT_CATEGORIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  details?: string;
}
