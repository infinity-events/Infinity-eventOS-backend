import { NotFoundException } from '@nestjs/common';
import { EntranceMethod, TicketStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SyncEntranceDto } from './dto/entrance.dto';
import { EntranceService } from './entrance.service';

describe('Offline entrance synchronization', () => {
  const festival = { id: 'festival', name: 'Festival' };
  const operatorId = 'operator';
  const scan: SyncEntranceDto = {
    operationId: 'offline-operation',
    ticketId: 'ticket',
    method: EntranceMethod.QR,
    scannedAt: '2026-01-01T10:00:00.000Z',
  };

  function fixture() {
    const ticket = {
      id: scan.ticketId,
      festivalId: festival.id,
      status: TicketStatus.GENERATED,
      paymentStatus: 'PAID',
      userId: 'participant',
      wristband: { id: 'wristband', festivalId: festival.id, activated: true },
    };
    const create = jest.fn(({ data }) =>
      Promise.resolve({
        id: data.id,
        createdAt: data.createdAt,
        method: data.method,
      }),
    );
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: ticket.id }]),
      festival: { findFirst: jest.fn().mockResolvedValue(festival) },
      ticket: {
        findFirst: jest.fn().mockResolvedValue(ticket),
        findMany: jest.fn().mockResolvedValue([ticket]),
      },
      entranceLog: { findFirst: jest.fn().mockResolvedValue(null), create },
    };
    const prisma = {
      $transaction: (callback: (client: typeof tx) => unknown) => callback(tx),
    } as unknown as PrismaService;
    return { service: new EntranceService(prisma), tx, ticket };
  }

  it('limits the snapshot to an owned festival and eligible tickets', async () => {
    const { service, tx } = fixture();
    await expect(
      service.offlineSnapshot(festival.id, operatorId),
    ).resolves.toMatchObject({ festival });
    expect(tx.festival.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: festival.id, ownerId: operatorId },
      }),
    );
    expect(tx.ticket.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          festivalId: festival.id,
          paymentStatus: 'PAID',
          status: { not: TicketStatus.CANCELLED },
        },
      }),
    );

    tx.festival.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.offlineSnapshot(festival.id, operatorId),
    ).rejects.toThrow(NotFoundException);
    expect(tx.ticket.findMany).toHaveBeenCalledTimes(1);
  });

  it('records the original scan time and accepts a retry of the same operation', async () => {
    const { service, tx } = fixture();
    const expected = {
      status: 'accepted',
      logId: scan.operationId,
      scannedAt: new Date(scan.scannedAt),
      method: scan.method,
    };
    await expect(
      service.syncOfflineEntrance(festival.id, operatorId, scan),
    ).resolves.toEqual(expected);
    expect(tx.entranceLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ operatorId }),
      }),
    );

    tx.entranceLog.findFirst.mockResolvedValue({
      id: expected.logId,
      createdAt: expected.scannedAt,
      method: expected.method,
    });
    await expect(
      service.syncOfflineEntrance(festival.id, operatorId, scan),
    ).resolves.toEqual(expected);
    expect(tx.entranceLog.create).toHaveBeenCalledTimes(1);
  });

  it('reports an entry recorded by another operation as a conflict', async () => {
    const { service, tx } = fixture();
    tx.entranceLog.findFirst.mockResolvedValue({
      id: 'other-entry',
      method: EntranceMethod.NFC,
    });
    await expect(
      service.syncOfflineEntrance(festival.id, operatorId, scan),
    ).resolves.toMatchObject({
      status: 'conflict',
      logId: 'other-entry',
      method: EntranceMethod.NFC,
    });
    expect(tx.entranceLog.create).not.toHaveBeenCalled();
  });

  it('rejects a cancelled ticket and an NFC scan with a superseded wristband', async () => {
    const { service, tx, ticket } = fixture();
    tx.ticket.findFirst.mockResolvedValueOnce({
      ...ticket,
      status: TicketStatus.CANCELLED,
    });
    await expect(
      service.syncOfflineEntrance(festival.id, operatorId, scan),
    ).resolves.toMatchObject({
      status: 'rejected',
    });
    await expect(
      service.syncOfflineEntrance(festival.id, operatorId, {
        ...scan,
        method: EntranceMethod.NFC,
        wristbandId: 'old-wristband',
      }),
    ).resolves.toMatchObject({ status: 'rejected' });
    expect(tx.entranceLog.create).not.toHaveBeenCalled();
  });
});
