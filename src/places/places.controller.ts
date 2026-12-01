import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { Public } from '../common/auth';
import { wrapList } from '../common/pagination';
import { PlacesService } from './places.service';

class AutocompleteQuery {
  @IsString()
  @MinLength(2)
  q!: string;

  @IsOptional()
  @IsString()
  session?: string;
}

class DetailsQuery {
  @IsString()
  @MinLength(1)
  placeId!: string;

  @IsOptional()
  @IsString()
  session?: string;
}

class ReverseQuery {
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}

@ApiTags('places')
@Controller('places')
export class PlacesController {
  constructor(private places: PlacesService) {}

  @Public()
  @Get('autocomplete')
  async autocomplete(@Query() query: AutocompleteQuery) {
    return wrapList(await this.places.autocomplete(query.q, query.session));
  }

  @Public()
  @Get('details')
  details(@Query() query: DetailsQuery) {
    return this.places.details(query.placeId, query.session);
  }

  @Public()
  @Get('reverse')
  reverse(@Query() query: ReverseQuery) {
    return this.places.reverse(query.lat, query.lng);
  }
}
