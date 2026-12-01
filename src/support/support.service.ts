import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma';
import { StorageService } from '../storage/storage.service';
import { SUPPORT_TICKET_STATUSES } from './dto';

const playerSelect = {
  id: true,
  type: true,
  description: true,
  attachmentUrl: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class SupportTicketsService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
  ) {}

  listMine(userId: string) {
    return this.prisma.supportTicket.findMany({
      where: { userId },
      select: playerSelect,
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(
    userId: string,
    input: { type: string; description: string },
    file?: Express.Multer.File,
  ) {
    const description = input.description.trim();
    if (description.length < 10) {
      throw new BadRequestException('Describe the issue in at least 10 characters');
    }
    const attachmentUrl = file ? (await this.storage.saveSupportImage(file)).url : null;
    return this.prisma.supportTicket.create({
      data: {
        userId,
        type: input.type,
        description,
        attachmentUrl,
      },
      select: playerSelect,
    });
  }

  /** Admin inbox. Permissions are checked on the admin controller. */
  list(status?: string) {
    if (status && !SUPPORT_TICKET_STATUSES.includes(status as (typeof SUPPORT_TICKET_STATUSES)[number])) {
      throw new BadRequestException('Unknown ticket status');
    }
    return this.prisma.supportTicket.findMany({
      where: status ? { status } : {},
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async setStatus(actorId: string, id: string, status: string) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    const updated = await this.prisma.supportTicket.update({
      where: { id },
      data: { status },
      include: { user: { select: { name: true, email: true } } },
    });
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action: 'support_ticket.status',
        entity: 'support_ticket',
        entityId: id,
        details: status,
      },
    });
    return updated;
  }
}
