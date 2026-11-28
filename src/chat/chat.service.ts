import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CreateRoomDto } from './dto';
import { checkPermission } from '../common/guards/permissions.guard';
import { RolePermissions } from '../common/config/permissions.config';

// Messages live for 7 days: each one carries its expiry date in the database
// and a nightly job removes the expired ones.
export const MESSAGE_TTL_DAYS = 7;

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(private prisma: PrismaService) {}

  // Get all chat rooms for a user in a company
  async getRooms(companyId: string, userId: string) {
    // Verify user belongs to company
    await this.verifyUserInCompany(companyId, userId);

    const rooms = await this.prisma.chatRoom.findMany({
      where: {
        companyId,
        participants: {
          some: { userId },
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
        messages: {
          where: { isDeleted: false, ...ChatService.notExpired() },
          take: 1,
          orderBy: { createdAt: 'desc' },
          include: {
            sender: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
              },
            },
          },
        },
      },
      orderBy: [
        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
    });

    // Older data can hold several direct rooms for the same pair; show only
    // the one getOrCreateDirectRoom resolves to (same ordering as above)
    const seenPairs = new Set<string>();
    const uniqueRooms = rooms.filter((room) => {
      if (room.type !== 'DIRECT') return true;
      const key = room.participants
        .map((p) => p.userId)
        .sort()
        .join(':');
      if (seenPairs.has(key)) return false;
      seenPairs.add(key);
      return true;
    });

    // Calculate unread count for each room
    return Promise.all(
      uniqueRooms.map(async (room) => {
        const participant = room.participants.find((p) => p.userId === userId);
        const unreadCount = participant?.lastReadAt
          ? await this.prisma.chatMessage.count({
              where: {
                roomId: room.id,
                createdAt: { gt: participant.lastReadAt },
                senderId: { not: userId },
                isDeleted: false,
                ...ChatService.notExpired(),
              },
            })
          : await this.prisma.chatMessage.count({
              where: {
                roomId: room.id,
                senderId: { not: userId },
                isDeleted: false,
                ...ChatService.notExpired(),
              },
            });

        return {
          ...room,
          unreadCount,
          lastMessage: room.messages[0] || null,
        };
      }),
    );
  }

  // Get or create direct chat room between two users
  async getOrCreateDirectRoom(
    companyId: string,
    userId: string,
    otherUserId: string,
  ) {
    // Verify both users belong to company
    await this.verifyUserInCompany(companyId, userId);
    await this.verifyUserInCompany(companyId, otherUserId);

    if (userId === otherUserId) {
      throw new BadRequestException('Cannot create chat with yourself');
    }

    // The other person must be able to open the app, otherwise nobody reads it
    if (!(await this.canUseChat(companyId, otherUserId))) {
      throw new BadRequestException('Този човек няма достъп до чата');
    }

    // One room per pair: serialise concurrent requests for the same pair
    const pairKey = `chat:${companyId}:${[userId, otherUserId].sort().join(':')}`;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pairKey}))`;
      return this.findOrCreateDirect(tx, companyId, userId, otherUserId);
    });
  }

  private async findOrCreateDirect(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string,
    otherUserId: string,
  ) {
    const existingRoom = await tx.chatRoom.findFirst({
      where: {
        companyId,
        type: 'DIRECT',
        AND: [
          { participants: { some: { userId } } },
          { participants: { some: { userId: otherUserId } } },
        ],
      },
      orderBy: [
        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    });

    if (existingRoom) {
      return existingRoom;
    }

    // Create new direct room
    return tx.chatRoom.create({
      data: {
        type: 'DIRECT',
        companyId,
        createdById: userId,
        participants: {
          create: [{ userId }, { userId: otherUserId }],
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    });
  }

  // Create a group chat room
  async createGroupRoom(companyId: string, userId: string, dto: CreateRoomDto) {
    // Verify creator belongs to company
    await this.verifyUserInCompany(companyId, userId);

    // Verify all participants belong to company
    for (const participantId of dto.participantIds) {
      await this.verifyUserInCompany(companyId, participantId);
    }

    // Ensure creator is in participants
    const allParticipantIds = [...new Set([userId, ...dto.participantIds])];

    return this.prisma.chatRoom.create({
      data: {
        name: dto.name,
        type: 'GROUP',
        companyId,
        createdById: userId,
        participants: {
          create: allParticipantIds.map((id) => ({
            userId: id,
            isAdmin: id === userId,
          })),
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
          },
        },
      },
    });
  }

  // Messages of a room, newest page first; `before` is the id of the oldest
  // message the client already has. A cursor (not page numbers) so that
  // messages arriving meanwhile never shift or repeat a page.
  async getMessages(
    companyId: string,
    userId: string,
    roomId: string,
    before?: string,
    limit: number = 50,
  ) {
    await this.verifyParticipant(roomId, userId);
    await this.assertRoomInCompany(roomId, companyId);

    const take = Math.min(Math.max(Number(limit) || 50, 1), 100);
    // Expired messages are gone for the reader even before the nightly cleanup
    const where: Prisma.ChatMessageWhereInput = {
      roomId,
      isDeleted: false,
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
    };

    if (before) {
      const cursor = await this.prisma.chatMessage.findFirst({
        where: { id: before, roomId },
        select: { id: true, createdAt: true },
      });
      if (cursor) {
        where.OR = [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ];
      }
    }

    const rows = await this.prisma.chatMessage.findMany({
      where,
      include: {
        sender: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });
    const hasMore = rows.length > take;
    const messages = rows.slice(0, take);

    // Opening the newest page means the person is reading the room
    if (!before) {
      await this.markAsRead(roomId, userId);
    }

    return {
      data: messages.reverse(), // chronological
      meta: { limit: take, hasMore },
    };
  }

  // Send a message
  async sendMessage(
    companyId: string,
    userId: string,
    roomId: string,
    content: string,
  ) {
    if (!content || !content.trim()) {
      throw new BadRequestException('Message cannot be empty');
    }

    // Verify user is participant, and that the room is in this company
    await this.verifyParticipant(roomId, userId);
    await this.assertRoomInCompany(roomId, companyId);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + MESSAGE_TTL_DAYS);

    const [message] = await this.prisma.$transaction([
      this.prisma.chatMessage.create({
        data: {
          content,
          roomId,
          senderId: userId,
          expiresAt,
        },
        include: {
          sender: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
      this.prisma.chatRoom.update({
        where: { id: roomId },
        data: { lastMessageAt: new Date() },
      }),
    ]);

    return message;
  }

  // Mark messages as read
  async markAsRead(roomId: string, userId: string) {
    await this.prisma.chatRoomParticipant.updateMany({
      where: {
        roomId,
        userId,
      },
      data: {
        lastReadAt: new Date(),
      },
    });
  }

  // Edit a message
  async editMessage(userId: string, messageId: string, content: string) {
    const message = await this.prisma.chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    if (message.senderId !== userId) {
      throw new ForbiddenException('Can only edit your own messages');
    }

    if (message.isDeleted) {
      throw new BadRequestException('Cannot edit a deleted message');
    }

    return this.prisma.chatMessage.update({
      where: { id: messageId },
      data: {
        content,
        isEdited: true,
      },
      include: {
        sender: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  // Delete a message (soft delete)
  async deleteMessage(userId: string, messageId: string) {
    const message = await this.prisma.chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    if (message.senderId !== userId) {
      throw new ForbiddenException('Can only delete your own messages');
    }

    return this.prisma.chatMessage.update({
      where: { id: messageId },
      data: { isDeleted: true },
    });
  }

  // Colleagues one can write to: people who can sign in and whose role has chat
  async getCompanyUsers(companyId: string) {
    const userCompanies = await this.prisma.userCompany.findMany({
      where: {
        companyId,
        leftAt: null,
        user: { isActive: true, loginEnabled: true },
      },
      include: {
        role: { select: { permissions: true } },
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            isActive: true,
          },
        },
      },
    });

    return userCompanies
      .filter((uc) => ChatService.roleHasChat(uc.role?.permissions))
      .map((uc) => uc.user);
  }

  private static notExpired(): Prisma.ChatMessageWhereInput {
    return { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
  }

  private static roleHasChat(permissions: unknown): boolean {
    return checkPermission(
      permissions as RolePermissions,
      'communication',
      'chat',
      'view',
    );
  }

  /** Active member of the company, able to sign in, with chat in the role. */
  async canUseChat(companyId: string, userId: string): Promise<boolean> {
    const [allowed] = await this.chatMembers(companyId, [userId]);
    return allowed === userId;
  }

  /** Of the given users, those who may currently use chat in this company. */
  async chatMembers(companyId: string, userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.userCompany.findMany({
      where: {
        companyId,
        userId: { in: userIds },
        leftAt: null,
        user: { isActive: true, loginEnabled: true },
        company: { isActive: true },
      },
      select: { userId: true, role: { select: { permissions: true } } },
    });
    return rows
      .filter((r) => ChatService.roleHasChat(r.role?.permissions))
      .map((r) => r.userId);
  }

  private async assertRoomInCompany(roomId: string, companyId: string) {
    const roomCompanyId = await this.getRoomCompanyId(roomId);
    if (roomCompanyId !== companyId) {
      throw new ForbiddenException('Room does not belong to this company');
    }
  }

  // Helper: Verify user belongs to company
  private async verifyUserInCompany(companyId: string, userId: string) {
    const userCompany = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
    });

    if (!userCompany) {
      throw new ForbiddenException('User does not belong to this company');
    }
  }

  // Verify user is participant in room (public for use by gateway)
  async verifyParticipant(roomId: string, userId: string) {
    const participant = await this.prisma.chatRoomParticipant.findUnique({
      where: {
        roomId_userId: {
          roomId,
          userId,
        },
      },
    });

    if (!participant) {
      throw new ForbiddenException('Not a participant in this chat room');
    }

    return participant;
  }

  // Get all participant user IDs for a room
  async getRoomParticipantIds(roomId: string): Promise<string[]> {
    const participants = await this.prisma.chatRoomParticipant.findMany({
      where: { roomId },
      select: { userId: true },
    });
    return participants.map((p) => p.userId);
  }

  // Get room's company ID
  async getRoomCompanyId(roomId: string): Promise<string | null> {
    const room = await this.prisma.chatRoom.findUnique({
      where: { id: roomId },
      select: { companyId: true },
    });
    return room?.companyId || null;
  }

  // Get company name by ID
  async getCompanyName(companyId: string): Promise<string | null> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { name: true },
    });
    return company?.name || null;
  }

  // Nightly cleanup of expired messages (3 AM)
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanupExpiredMessages() {
    try {
      const result = await this.prisma.chatMessage.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
      this.logger.log(`Cleaned up ${result.count} expired chat messages`);
    } catch (error) {
      this.logger.error('Failed to cleanup expired messages:', error);
    }
  }
}
