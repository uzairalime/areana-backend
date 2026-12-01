import { Body, Controller, Get, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/auth';
import { wrapList } from '../common/pagination';
import { CreateSupportTicketDto } from './dto';
import { SupportTicketsService } from './support.service';

@ApiTags('support')
@ApiBearerAuth()
@Controller('support-tickets')
export class SupportTicketsController {
  constructor(private tickets: SupportTicketsService) {}

  @Get()
  async listMine(@CurrentUser() user: AuthUser) {
    return wrapList(await this.tickets.listMine(user.id));
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image'))
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSupportTicketDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.tickets.create(user.id, dto, file);
  }
}
