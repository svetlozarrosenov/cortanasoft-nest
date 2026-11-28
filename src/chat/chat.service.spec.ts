import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ChatService } from './chat.service';
import { PrismaService } from '../prisma/prisma.service';

const mockPrisma = {
  chatRoom: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  chatMessage: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
    deleteMany: jest.fn(),
  },
  chatRoomParticipant: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn(),
  },
  userCompany: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
  $transaction: jest.fn(),
  $executeRaw: jest.fn(),
};

const CHAT_ROLE = { permissions: { modules: { communication: { enabled: true, pages: { chat: { enabled: true, actions: { view: true } } } } } } };
// Interactive transactions run against the same mock
const passThroughTx = () =>
  mockPrisma.$transaction.mockImplementation((arg: any) =>
    typeof arg === 'function' ? arg(mockPrisma) : Promise.resolve(arg),
  );
// Everybody asked about may use chat
const allowChat = () =>
  mockPrisma.userCompany.findMany.mockImplementation(({ where }: any) =>
    Promise.resolve(
      (where.userId?.in ?? []).map((userId: string) => ({ userId, role: CHAT_ROLE })),
    ),
  );

describe('ChatService', () => {
  let service: ChatService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();
    service = module.get<ChatService>(ChatService);
  });

  // Helper: make verifyUserInCompany pass
  const allowUser = (...userIds: string[]) => {
    for (const id of userIds) {
      mockPrisma.userCompany.findUnique.mockImplementation(({ where }) => {
        if (userIds.includes(where.userId_companyId.userId)) {
          return Promise.resolve({ userId: where.userId_companyId.userId });
        }
        return Promise.resolve(null);
      });
    }
  };

  // Helper: make verifyParticipant pass
  const allowParticipant = (roomId: string, userId: string) => {
    mockPrisma.chatRoomParticipant.findUnique.mockResolvedValue({
      roomId,
      userId,
      lastReadAt: new Date(),
    });
  };

  describe('getOrCreateDirectRoom', () => {
    beforeEach(() => {
      passThroughTx();
      allowChat();
    });

    it('refuses a colleague who cannot use chat (no sign-in, left, role without chat)', async () => {
      allowUser('u1', 'u2');
      mockPrisma.userCompany.findMany.mockResolvedValue([]);
      await expect(
        service.getOrCreateDirectRoom('c1', 'u1', 'u2'),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.chatRoom.create).not.toHaveBeenCalled();
    });

    it('takes a lock per pair so two clicks cannot create two rooms', async () => {
      allowUser('u1', 'u2');
      mockPrisma.chatRoom.findFirst.mockResolvedValue({ id: 'r1' });
      await service.getOrCreateDirectRoom('c1', 'u2', 'u1');
      expect(mockPrisma.$executeRaw).toHaveBeenCalledTimes(1);
      // same key whichever of the two asks
      expect(mockPrisma.$executeRaw.mock.calls[0][1]).toBe('chat:c1:u1:u2');
    });

    it('should return existing direct room if found', async () => {
      allowUser('u1', 'u2');
      const existingRoom = {
        id: 'room1',
        type: 'DIRECT',
        participants: [
          { userId: 'u1', user: { id: 'u1', firstName: 'A', lastName: 'B' } },
          { userId: 'u2', user: { id: 'u2', firstName: 'C', lastName: 'D' } },
        ],
      };
      mockPrisma.chatRoom.findFirst.mockResolvedValue(existingRoom);

      const result = await service.getOrCreateDirectRoom('c1', 'u1', 'u2');

      expect(result.id).toBe('room1');
      expect(mockPrisma.chatRoom.create).not.toHaveBeenCalled();
    });

    it('should create new direct room if none exists', async () => {
      allowUser('u1', 'u2');
      mockPrisma.chatRoom.findFirst.mockResolvedValue(null);
      mockPrisma.chatRoom.create.mockResolvedValue({
        id: 'room-new',
        type: 'DIRECT',
        participants: [
          { userId: 'u1', user: { id: 'u1' } },
          { userId: 'u2', user: { id: 'u2' } },
        ],
      });

      const result = await service.getOrCreateDirectRoom('c1', 'u1', 'u2');

      expect(result.id).toBe('room-new');
      expect(mockPrisma.chatRoom.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'DIRECT',
            companyId: 'c1',
            createdById: 'u1',
          }),
        }),
      );
    });

    it('should throw BadRequestException when chatting with yourself', async () => {
      allowUser('u1');

      await expect(
        service.getOrCreateDirectRoom('c1', 'u1', 'u1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ForbiddenException when user not in company', async () => {
      mockPrisma.userCompany.findUnique.mockResolvedValue(null);

      await expect(
        service.getOrCreateDirectRoom('c1', 'u1', 'u2'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when other user not in company', async () => {
      mockPrisma.userCompany.findUnique
        .mockResolvedValueOnce({ userId: 'u1' }) // u1 passes
        .mockResolvedValueOnce(null); // u2 fails

      await expect(
        service.getOrCreateDirectRoom('c1', 'u1', 'u2'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('createGroupRoom', () => {
    it('should create group room with creator as admin', async () => {
      allowUser('u1', 'u2', 'u3');
      mockPrisma.chatRoom.create.mockResolvedValue({
        id: 'grp1',
        name: 'Team',
        type: 'GROUP',
        participants: [
          { userId: 'u1', isAdmin: true },
          { userId: 'u2', isAdmin: false },
          { userId: 'u3', isAdmin: false },
        ],
      });

      const dto = { name: 'Team', type: 'GROUP' as const, participantIds: ['u2', 'u3'] };
      const result = await service.createGroupRoom('c1', 'u1', dto as any);

      expect(result.type).toBe('GROUP');
      expect(mockPrisma.chatRoom.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'Team',
            type: 'GROUP',
            createdById: 'u1',
          }),
        }),
      );
    });

    it('should auto-include creator in participants', async () => {
      allowUser('u1', 'u2');
      mockPrisma.chatRoom.create.mockResolvedValue({ id: 'grp1' });

      // Creator u1 is NOT in participantIds but should be auto-added
      await service.createGroupRoom('c1', 'u1', {
        name: 'Chat',
        type: 'GROUP',
        participantIds: ['u2'],
      } as any);

      const createCall = mockPrisma.chatRoom.create.mock.calls[0][0];
      const createdParticipants = createCall.data.participants.create;
      const userIds = createdParticipants.map((p: any) => p.userId);
      expect(userIds).toContain('u1');
      expect(userIds).toContain('u2');
    });

    it('should deduplicate if creator is in participantIds', async () => {
      allowUser('u1', 'u2');
      mockPrisma.chatRoom.create.mockResolvedValue({ id: 'grp1' });

      await service.createGroupRoom('c1', 'u1', {
        name: 'Chat',
        type: 'GROUP',
        participantIds: ['u1', 'u2'],
      } as any);

      const createCall = mockPrisma.chatRoom.create.mock.calls[0][0];
      const createdParticipants = createCall.data.participants.create;
      // u1 should appear only once
      const u1Count = createdParticipants.filter((p: any) => p.userId === 'u1').length;
      expect(u1Count).toBe(1);
    });

    it('should throw ForbiddenException when participant not in company', async () => {
      mockPrisma.userCompany.findUnique
        .mockResolvedValueOnce({ userId: 'u1' }) // creator OK
        .mockResolvedValueOnce(null); // participant fails

      await expect(
        service.createGroupRoom('c1', 'u1', {
          participantIds: ['u-bad'],
        } as any),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('sendMessage', () => {
    it('saves the message with a 7-day expiry date', async () => {
      allowParticipant('room1', 'u1');
      mockPrisma.chatRoom.findUnique.mockResolvedValue({ companyId: 'c1' });
      mockPrisma.chatMessage.create.mockReturnValue('create-op');
      mockPrisma.chatRoom.update.mockReturnValue('update-op');
      mockPrisma.$transaction.mockResolvedValue([{ id: 'msg1', content: 'Hello' }, {}]);

      const result = await service.sendMessage('c1', 'u1', 'room1', 'Hello');

      expect(result.content).toBe('Hello');
      expect(mockPrisma.$transaction.mock.calls[0][0]).toHaveLength(2);
      const expiresAt: Date = mockPrisma.chatMessage.create.mock.calls[0][0].data.expiresAt;
      const days = (expiresAt.getTime() - Date.now()) / 86400000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
    });

    it('refuses a room of another company', async () => {
      allowParticipant('room1', 'u1');
      mockPrisma.chatRoom.findUnique.mockResolvedValue({ companyId: 'c-other' });
      await expect(service.sendMessage('c1', 'u1', 'room1', 'Hello')).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('refuses an empty message', async () => {
      await expect(service.sendMessage('c1', 'u1', 'room1', '   ')).rejects.toThrow(BadRequestException);
    });

    it('should throw ForbiddenException when not a participant', async () => {
      mockPrisma.chatRoomParticipant.findUnique.mockResolvedValue(null);

      await expect(
        service.sendMessage('c1', 'u1', 'room1', 'Hello'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('getMessages', () => {
    const room = () => {
      allowParticipant('room1', 'u1');
      mockPrisma.chatRoom.findUnique.mockResolvedValue({ companyId: 'c1' });
      mockPrisma.chatRoomParticipant.updateMany.mockResolvedValue({});
    };

    it('returns the newest page in chronological order and marks the room read', async () => {
      room();
      mockPrisma.chatMessage.findMany.mockResolvedValue([
        { id: 'msg2', createdAt: new Date('2026-02-21T10:01:00Z') },
        { id: 'msg1', createdAt: new Date('2026-02-21T10:00:00Z') },
      ]);

      const result = await service.getMessages('c1', 'u1', 'room1');

      expect(result.data.map((m: any) => m.id)).toEqual(['msg1', 'msg2']);
      expect(result.meta.hasMore).toBe(false);
      expect(mockPrisma.chatRoomParticipant.updateMany).toHaveBeenCalledTimes(1);
    });

    it('reports more when there are older messages than the page holds', async () => {
      room();
      mockPrisma.chatMessage.findMany.mockResolvedValue([{ id: 'm3' }, { id: 'm2' }, { id: 'm1' }]);

      const result = await service.getMessages('c1', 'u1', 'room1', undefined, 2);

      expect(mockPrisma.chatMessage.findMany.mock.calls[0][0].take).toBe(3);
      expect(result.data.map((m: any) => m.id)).toEqual(['m2', 'm3']);
      expect(result.meta.hasMore).toBe(true);
    });

    it('loads strictly older than the cursor and does not mark as read', async () => {
      room();
      const at = new Date('2026-02-21T10:00:00Z');
      mockPrisma.chatMessage.findFirst.mockResolvedValue({ id: 'm5', createdAt: at });
      mockPrisma.chatMessage.findMany.mockResolvedValue([]);

      await service.getMessages('c1', 'u1', 'room1', 'm5', 50);

      const where = mockPrisma.chatMessage.findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual([
        { createdAt: { lt: at } },
        { createdAt: at, id: { lt: 'm5' } },
      ]);
      expect(mockPrisma.chatRoomParticipant.updateMany).not.toHaveBeenCalled();
    });

    it('hides expired messages from the reader', async () => {
      room();
      mockPrisma.chatMessage.findMany.mockResolvedValue([]);
      await service.getMessages('c1', 'u1', 'room1');
      const where = mockPrisma.chatMessage.findMany.mock.calls[0][0].where;
      expect(where.isDeleted).toBe(false);
      expect(where.AND[0].OR).toEqual([
        { expiresAt: null },
        { expiresAt: { gt: expect.any(Date) } },
      ]);
    });

    it('should throw ForbiddenException when room belongs to different company', async () => {
      allowParticipant('room1', 'u1');
      mockPrisma.chatRoom.findUnique.mockResolvedValue({ companyId: 'c-other' });

      await expect(
        service.getMessages('c1', 'u1', 'room1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when not a participant', async () => {
      mockPrisma.chatRoomParticipant.findUnique.mockResolvedValue(null);

      await expect(
        service.getMessages('c1', 'u1', 'room1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('editMessage', () => {
    it('should edit own message and set isEdited flag', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue({
        id: 'msg1',
        senderId: 'u1',
        isDeleted: false,
      });
      mockPrisma.chatMessage.update.mockResolvedValue({
        id: 'msg1',
        content: 'Updated',
        isEdited: true,
      });

      const result = await service.editMessage('u1', 'msg1', 'Updated');

      expect(result.isEdited).toBe(true);
      expect(mockPrisma.chatMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { content: 'Updated', isEdited: true },
        }),
      );
    });

    it('should throw NotFoundException for non-existent message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue(null);

      await expect(
        service.editMessage('u1', 'bad', 'text'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when editing another users message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue({
        id: 'msg1',
        senderId: 'u2', // different user
        isDeleted: false,
      });

      await expect(
        service.editMessage('u1', 'msg1', 'hacked'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw BadRequestException when editing deleted message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue({
        id: 'msg1',
        senderId: 'u1',
        isDeleted: true,
      });

      await expect(
        service.editMessage('u1', 'msg1', 'text'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('deleteMessage', () => {
    it('should soft delete own message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue({
        id: 'msg1',
        senderId: 'u1',
      });
      mockPrisma.chatMessage.update.mockResolvedValue({
        id: 'msg1',
        isDeleted: true,
      });

      const result = await service.deleteMessage('u1', 'msg1');

      expect(result.isDeleted).toBe(true);
      expect(mockPrisma.chatMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg1' },
        data: { isDeleted: true },
      });
    });

    it('should throw NotFoundException for non-existent message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue(null);

      await expect(
        service.deleteMessage('u1', 'bad'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ForbiddenException when deleting another users message', async () => {
      mockPrisma.chatMessage.findUnique.mockResolvedValue({
        id: 'msg1',
        senderId: 'u2',
      });

      await expect(
        service.deleteMessage('u1', 'msg1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('markAsRead', () => {
    it('should update lastReadAt for participant', async () => {
      mockPrisma.chatRoomParticipant.updateMany.mockResolvedValue({ count: 1 });

      await service.markAsRead('room1', 'u1');

      expect(mockPrisma.chatRoomParticipant.updateMany).toHaveBeenCalledWith({
        where: { roomId: 'room1', userId: 'u1' },
        data: { lastReadAt: expect.any(Date) },
      });
    });
  });

  describe('getRooms', () => {
    it('should return rooms with unread count', async () => {
      allowUser('u1');
      mockPrisma.chatRoom.findMany.mockResolvedValue([
        {
          id: 'room1',
          type: 'DIRECT',
          participants: [
            { userId: 'u1', lastReadAt: new Date('2026-02-20T00:00:00Z') },
            { userId: 'u2', lastReadAt: null },
          ],
          messages: [{ id: 'msg1', content: 'Last', sender: { id: 'u2' } }],
        },
      ]);
      // unread count for u1 (has lastReadAt)
      mockPrisma.chatMessage.count.mockResolvedValue(3);

      const result = await service.getRooms('c1', 'u1');

      expect(result).toHaveLength(1);
      expect(result[0].unreadCount).toBe(3);
      expect(result[0].lastMessage.id).toBe('msg1');
    });

    it('should count all non-own messages as unread when lastReadAt is null', async () => {
      allowUser('u1');
      mockPrisma.chatRoom.findMany.mockResolvedValue([
        {
          id: 'room1',
          type: 'DIRECT',
          participants: [
            { userId: 'u1', lastReadAt: null }, // never read
          ],
          messages: [],
        },
      ]);
      mockPrisma.chatMessage.count.mockResolvedValue(10);

      const result = await service.getRooms('c1', 'u1');

      expect(result[0].unreadCount).toBe(10);
      // Should count messages without lastReadAt filter
      expect(mockPrisma.chatMessage.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            roomId: 'room1',
            senderId: { not: 'u1' },
            isDeleted: false,
          }),
        }),
      );
    });

    it('should throw ForbiddenException when user not in company', async () => {
      mockPrisma.userCompany.findUnique.mockResolvedValue(null);

      await expect(service.getRooms('c1', 'u-bad')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('getCompanyUsers', () => {
    it('asks only for people who can sign in and have not left, and drops roles without chat', async () => {
      mockPrisma.userCompany.findMany.mockResolvedValue([
        { role: CHAT_ROLE, user: { id: 'u1' } },
        { role: { permissions: { modules: {} } }, user: { id: 'u2' } },
        { role: CHAT_ROLE, user: { id: 'u3' } },
      ]);

      const result = await service.getCompanyUsers('c1');

      expect(result.map((u: any) => u.id)).toEqual(['u1', 'u3']);
      expect(mockPrisma.userCompany.findMany.mock.calls[0][0].where).toEqual({
        companyId: 'c1',
        leftAt: null,
        user: { isActive: true, loginEnabled: true },
      });
    });
  });

  describe('chatMembers', () => {
    it('keeps only current members whose role has chat', async () => {
      mockPrisma.userCompany.findMany.mockResolvedValue([
        { userId: 'u1', role: CHAT_ROLE },
        { userId: 'u2', role: { permissions: null } },
      ]);
      expect(await service.chatMembers('c1', ['u1', 'u2', 'gone'])).toEqual(['u1']);
      expect(await service.canUseChat('c1', 'u1')).toBe(true);
      mockPrisma.userCompany.findMany.mockResolvedValue([]);
      expect(await service.canUseChat('c1', 'gone')).toBe(false);
    });
  });

  describe('getRoomParticipantIds', () => {
    it('should return all participant user IDs', async () => {
      mockPrisma.chatRoomParticipant.findMany.mockResolvedValue([
        { userId: 'u1' },
        { userId: 'u2' },
        { userId: 'u3' },
      ]);

      const result = await service.getRoomParticipantIds('room1');

      expect(result).toEqual(['u1', 'u2', 'u3']);
    });
  });

  describe('getRoomCompanyId', () => {
    it('should return the rooms company ID', async () => {
      mockPrisma.chatRoom.findUnique.mockResolvedValue({ companyId: 'c1' });

      const result = await service.getRoomCompanyId('room1');
      expect(result).toBe('c1');
    });

    it('should return null when room not found', async () => {
      mockPrisma.chatRoom.findUnique.mockResolvedValue(null);

      const result = await service.getRoomCompanyId('bad');
      expect(result).toBeNull();
    });
  });

  describe('cleanupExpiredMessages', () => {
    it('deletes the messages whose expiry date has passed', async () => {
      mockPrisma.chatMessage.deleteMany.mockResolvedValue({ count: 5 });
      await service.cleanupExpiredMessages();
      expect(mockPrisma.chatMessage.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lt: expect.any(Date) } },
      });
    });

    it('does not throw when the cleanup fails', async () => {
      mockPrisma.chatMessage.deleteMany.mockRejectedValue(new Error('DB error'));
      await expect(service.cleanupExpiredMessages()).resolves.not.toThrow();
    });
  });

  describe('verifyParticipant', () => {
    it('should return participant when found', async () => {
      const participant = { roomId: 'room1', userId: 'u1', lastReadAt: new Date() };
      mockPrisma.chatRoomParticipant.findUnique.mockResolvedValue(participant);

      const result = await service.verifyParticipant('room1', 'u1');
      expect(result).toEqual(participant);
    });

    it('should throw ForbiddenException when not participant', async () => {
      mockPrisma.chatRoomParticipant.findUnique.mockResolvedValue(null);

      await expect(
        service.verifyParticipant('room1', 'u1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
