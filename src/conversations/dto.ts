import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class OpenConversationDto {
  @ApiProperty({ example: 'venue_cuid' })
  @IsString()
  @MinLength(1)
  venueId!: string;

  @ApiPropertyOptional({ description: 'Attach this booking as the thread context chip.' })
  @IsOptional()
  @IsString()
  bookingId?: string;
}

export class SendChatMessageDto {
  @ApiProperty({ example: 'Is parking available?' })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  body!: string;
}
