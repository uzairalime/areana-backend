import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { SupportTicketsController } from './support.controller';
import { SupportTicketsService } from './support.service';

@Module({
  imports: [StorageModule],
  controllers: [SupportTicketsController],
  providers: [SupportTicketsService],
  exports: [SupportTicketsService],
})
export class SupportModule {}
