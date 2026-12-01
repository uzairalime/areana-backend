import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export const SUPPORT_TICKET_TYPES = ['booking', 'payment', 'venue', 'account', 'other'] as const;
export const SUPPORT_TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;

export class CreateSupportTicketDto {
  @ApiProperty({ enum: SUPPORT_TICKET_TYPES })
  @IsIn(SUPPORT_TICKET_TYPES)
  type: string;

  @ApiProperty({ example: 'My booking shows the wrong court.' })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  description: string;
}

export class SetSupportTicketStatusDto {
  @ApiProperty({ enum: SUPPORT_TICKET_STATUSES })
  @IsIn(SUPPORT_TICKET_STATUSES)
  status: string;
}
