import { isEmail } from 'class-validator';
import { sendRentalSummary } from './rental-mail';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Inject, forwardRef } from '@nestjs/common';

import {
  InventoryAssetStatus,
  InventoryMovementType,
  RentalStatus,
} from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { TelegramService } from '../telegram/telegram.service';

@Injectable()
export class InventoryService {
  constructor(
    private prisma: PrismaService,
    @Inject(forwardRef(() => TelegramService))
    private telegram: TelegramService,
  ) {}

  // ============================================================
  // ASSETS
  // ============================================================

  async getAssets() {
  return this.prisma.inventoryAsset.findMany({
    where: {
      status: {
        not: 'DISMISSED',
      },
    },

    orderBy: {
      assetCode: 'asc',
    },

    include: {
      rentalItems: {
        where: {
          returnedAt: null,

          rental: {
            status: RentalStatus.ACTIVE,
          },
        },

        include: {
          rental: true,
        },
      },
    },
  });
}

  async getAssetByCode(assetCode: string) {
    const asset = await this.prisma.inventoryAsset.findUnique({
      where: {
        assetCode,
      },
      include: {
        rentalItems: {
          where: {
            returnedAt: null,
            rental: {
              status: RentalStatus.ACTIVE,
            },
          },
          include: {
            rental: true,
          },
        },
        movements: {
          orderBy: {
            createdAt: 'desc',
          },
          take: 20,
        },
      },
    });

    if (!asset) {
      throw new NotFoundException(
        'Asset non trovato',
      );
    }

    return asset;
  }

  async createAsset(
    data: {
      name: string;
      description?: string;
      category?: string;
      serialNumber?: string;
    },
    operatorId?: string,
  ) {
    const assetCode =
      await this.generateAssetCode();

    const asset =
      await this.prisma.inventoryAsset.create({
        data: {
          assetCode,
          name: data.name,
          description: data.description,
          category: data.category,
          serialNumber: data.serialNumber,
        },
      });

    await this.prisma.inventoryMovement.create({
      data: {
        assetId: asset.id,
        type: InventoryMovementType.CREATED,
        operatorId,
        note: 'Asset creato',
      },
    });

    return asset;
  }

  async deleteAsset(assetCode: string) {
  const asset =
    await this.prisma.inventoryAsset.findUnique({
      where: {
        assetCode,
      },
      include: {
        rentalItems: true,
        movements: true,
      },
    });

  if (!asset) {
    throw new NotFoundException(
      'Asset non trovato',
    );
  }

  // Un asset attualmente noleggiato
  // non può essere eliminato o dismesso.
  if (asset.status === 'RENTED') {
    throw new BadRequestException(
      'Non puoi eliminare un asset attualmente noleggiato. Registra prima la restituzione.',
    );
  }

  const hasHistory =
    asset.rentalItems.length > 0 ||
    asset.movements.length > 0;

  // Se l'asset non ha mai avuto attività,
  // possiamo eliminarlo definitivamente.
  if (!hasHistory) {
    await this.prisma.inventoryAsset.delete({
      where: {
        assetCode,
      },
    });

    return {
      success: true,
      action: 'DELETED',
      message: 'Asset eliminato definitivamente.',
    };
  }

  // Se ha uno storico, NON cancelliamo il record.
  // Lo dismettiamo mantenendo tutta la cronologia.
  const updated =
    await this.prisma.inventoryAsset.update({
      where: {
        assetCode,
      },
      data: {
        status: 'DISMISSED',
      },
    });

  return {
    success: true,
    action: 'DISMISSED',
    message:
      'Asset dismesso. Lo storico è stato conservato.',
    asset: updated,
  };
}

  // ============================================================
  // RENTALS
  // ============================================================

  async createRental(
    data: {
      assetCodes: string[];
      customerName: string;
      customerCompany?: string;
      customerEmail?: string;
      customerPhone?: string;
      notes?: string;
      expectedReturnAt?: string;
    },
    operatorId?: string,
  ) {
    if (
      !data.assetCodes ||
      data.assetCodes.length === 0
    ) {
      throw new BadRequestException(
        'Nessun asset selezionato',
      );
    }

    const email = typeof data.customerEmail === 'string' ? data.customerEmail.trim() : '';
    if (!isEmail(email, { allow_utf8_local_part: false }) || /[<>,;\s]/.test(email)) {
      throw new BadRequestException('Inserisci un indirizzo email valido.');
    }

    const uniqueCodes = [
      ...new Set(data.assetCodes),
    ];

    const assets =
      await this.prisma.inventoryAsset.findMany({
        where: {
          assetCode: {
            in: uniqueCodes,
          },
        },
      });

    if (assets.length !== uniqueCodes.length) {
      throw new NotFoundException(
        'Uno o più asset non sono stati trovati',
      );
    }

    const unavailable = assets.filter(
      asset =>
        asset.status !==
        InventoryAssetStatus.AVAILABLE,
    );

    if (unavailable.length > 0) {
      throw new BadRequestException(
        `Asset non disponibili: ${unavailable
          .map(asset => asset.assetCode)
          .join(', ')}`,
      );
    }

    const rental = await this.prisma.$transaction(
      async tx => {
        const rental =
          await tx.rental.create({
            data: {
              customerName:
                data.customerName,
              customerCompany:
                data.customerCompany,
              customerEmail: email,
              customerPhone:
                data.customerPhone,
              notes: data.notes,
              expectedReturnAt:
                data.expectedReturnAt
                  ? new Date(
                      data.expectedReturnAt,
                    )
                  : undefined,
              operatorId,
            },
          });

        for (const asset of assets) {
          await tx.rentalItem.create({
            data: {
              rentalId: rental.id,
              assetId: asset.id,
            },
          });

          await tx.inventoryAsset.update({
            where: {
              id: asset.id, status: InventoryAssetStatus.AVAILABLE,
            },
            data: {
              status:
                InventoryAssetStatus.RENTED,
            },
          });

          await tx.inventoryMovement.create({
            data: {
              assetId: asset.id,
              rentalId: rental.id,
              operatorId,
              type:
                InventoryMovementType.RENTED,
              note: `Noleggiato a ${data.customerName}`,
            },
          });
        }

        return tx.rental.findUnique({
          where: {
            id: rental.id,
          },
          include: {
            items: {
              include: {
                asset: true,
              },
            },
          },
        });
      },
    );

    if (!rental) throw new NotFoundException('Noleggio non trovato');
    const emailSent = await sendRentalSummary(rental, email);
    const rentedAssetCodes = rental?.items.map((item) => item.asset.assetCode).join(', ') || '—';
    const rentalNotification = [
      '🔔 <b>Nuovo noleggio registrato</b>',
      `<b>Cliente:</b> ${this.telegram.escapeHtml(data.customerName)}`,
      data.customerCompany ? `<b>Azienda:</b> ${this.telegram.escapeHtml(data.customerCompany)}` : null,
      data.customerEmail ? `<b>Email:</b> ${this.telegram.escapeHtml(data.customerEmail)}` : null,
      data.customerPhone ? `<b>Telefono:</b> ${this.telegram.escapeHtml(data.customerPhone)}` : null,
      `<b>Asset:</b> ${this.telegram.escapeHtml(rentedAssetCodes)}`,
      data.expectedReturnAt ? `<b>Restituzione prevista:</b> ${this.telegram.escapeHtml(data.expectedReturnAt)}` : '<b>Restituzione prevista:</b> non indicata',
      data.notes ? `<b>Note:</b> ${this.telegram.escapeHtml(data.notes)}` : null,
    ].filter(Boolean).join('\n');
    await this.telegram.notifyAdmins(rentalNotification);

    return { ...rental, emailSent };
  }

  async returnRental(id: string, operatorId: string) {
    const returnedAt = new Date();
    const result = await this.prisma.$transaction(async tx => {
      const closed = await tx.rental.updateMany({
        where: { id, status: RentalStatus.ACTIVE },
        data: { status: RentalStatus.RETURNED, returnedAt },
      });
      if (!closed.count) throw new ConflictException('Noleggio non attivo');

      const where = { rentalId: id, returnedAt: null };
      const items = await tx.rentalItem.findMany({ where, select: { assetId: true } });
      if (items.length) {
        const released = await tx.inventoryAsset.updateMany({
          where: { id: { in: items.map(item => item.assetId) }, status: 'RENTED' },
          data: { status: 'AVAILABLE' },
        });
        if (released.count !== items.length) {
          throw new ConflictException('Stato degli asset incoerente. Verifica il noleggio.');
        }
        await tx.rentalItem.updateMany({ where, data: { returnedAt } });
        await tx.inventoryMovement.createMany({
          data: items.map(({ assetId }) => ({
            assetId, rentalId: id, operatorId, type: InventoryMovementType.RETURNED,
            note: 'Restituzione noleggio',
          })),
        });
      }
      return { id, returned: items.length };
    });
    return result;
  }

  async returnAsset(
    assetCode: string,
    operatorId?: string,
  ) {
    const asset =
      await this.prisma.inventoryAsset.findUnique({
        where: {
          assetCode,
        },
        include: {
          rentalItems: {
            where: {
              returnedAt: null,
              rental: {
                status: RentalStatus.ACTIVE,
              },
            },
            include: {
              rental: true,
            },
          },
        },
      });

    if (!asset) {
      throw new NotFoundException(
        'Asset non trovato',
      );
    }

    if (
      asset.status !==
      InventoryAssetStatus.RENTED
    ) {
      throw new BadRequestException(
        'Questo asset non risulta noleggiato',
      );
    }

    const activeItem =
      asset.rentalItems[0];

    if (!activeItem) {
      throw new BadRequestException(
        'Noleggio attivo non trovato',
      );
    }

    const returnedAsset = await this.prisma.$transaction(
      async tx => {
        // Serialize individual and full returns on the same rental.
        const active = await tx.rental.updateMany({
          where: { id: activeItem.rentalId, status: RentalStatus.ACTIVE },
          data: { returnedAt: null },
        });
        if (!active.count) throw new ConflictException('Noleggio già chiuso');
        await tx.rentalItem.update({
          where: {
            id: activeItem.id, returnedAt: null,
          },
          data: {
            returnedAt: new Date(),
          },
        });

        const remaining =
          await tx.rentalItem.count({
            where: {
              rentalId:
                activeItem.rentalId,
              returnedAt: null,
            },
          });

        if (remaining === 0) {
          await tx.rental.update({
            where: {
              id: activeItem.rentalId,
            },
            data: {
              status:
                RentalStatus.RETURNED,
              returnedAt: new Date(),
            },
          });
        }

        await tx.inventoryAsset.update({
          where: {
            id: asset.id,
          },
          data: {
            status:
              InventoryAssetStatus.AVAILABLE,
          },
        });

        await tx.inventoryMovement.create({
          data: {
            assetId: asset.id,
            rentalId: activeItem.rentalId,
            operatorId,
            type:
              InventoryMovementType.RETURNED,
            note: 'Asset restituito',
          },
        });

        return tx.inventoryAsset.findUnique({
          where: {
            id: asset.id,
          },
        });
      },
    );

    await this.telegram.notifyAdmins(
      '✅ <b>Asset restituito</b>\nApri Infinity Warehouse per visualizzare i dettagli.',
    );

    return returnedAsset;
  }

  // ============================================================
  // RENTALS LIST
  // ============================================================

  async getRentals() {
    return this.prisma.rental.findMany({
      orderBy: {
        rentedAt: 'desc',
      },
      include: {
        operator: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        items: {
          include: {
            asset: true,
          },
        },
      },
    });
  }

  async getRental(id: string) {
    const rental =
      await this.prisma.rental.findUnique({
        where: {
          id,
        },
        include: {
          operator: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          items: {
            include: {
              asset: true,
            },
          },
          movements: {
            orderBy: {
              createdAt: 'desc',
            },
          },
        },
      });

    if (!rental) {
      throw new NotFoundException(
        'Noleggio non trovato',
      );
    }

    return rental;
  }

  // ============================================================
  // HISTORY
  // ============================================================

  async getMovements() {
    return this.prisma.inventoryMovement.findMany({
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        asset: true,
        rental: true,
        operator: {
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

  // ============================================================
  // STATS
  // ============================================================

  async getStats() {
    const [
      total,
      available,
      rented,
      maintenance,
      lost,
      activeRentals,
    ] = await Promise.all([
      this.prisma.inventoryAsset.count(),

      this.prisma.inventoryAsset.count({
        where: {
          status:
            InventoryAssetStatus.AVAILABLE,
        },
      }),

      this.prisma.inventoryAsset.count({
        where: {
          status:
            InventoryAssetStatus.RENTED,
        },
      }),

      this.prisma.inventoryAsset.count({
        where: {
          status: { in: ['CHECK_REQUIRED', 'MAINTENANCE', 'BROKEN'] },
        },
      }),

      this.prisma.inventoryAsset.count({
        where: {
          status:
            InventoryAssetStatus.LOST,
        },
      }),

      this.prisma.rental.count({
        where: {
          status: RentalStatus.ACTIVE,
        },
      }),
    ]);

    return {
      total,
      available,
      rented,
      maintenance,
      lost,
      activeRentals,
    };
  }

  // ============================================================
  // PRIVATE
  // ============================================================

  private async generateAssetCode() {
    const last =
      await this.prisma.inventoryAsset.findFirst({
        orderBy: {
          createdAt: 'desc',
        },
        select: {
          assetCode: true,
        },
      });

    if (!last) {
      return 'INV-000001';
    }

    const match =
      last.assetCode.match(
        /^INV-(\d+)$/,
      );

    if (!match) {
      return 'INV-000001';
    }

    const next =
      Number(match[1]) + 1;

    return `INV-${String(next).padStart(
      6,
      '0',
    )}`;
  }

  async updateAsset(
  assetCode: string,
  data: {
    name?: string;
    description?: string;
    category?: string;
    status?: string;
    serialNumber?: string;
  },
) {
  const asset = await this.prisma.inventoryAsset.findUnique({
    where: { assetCode },
  });

  if (!asset) {
    throw new NotFoundException("Asset non trovato.");
  }

  const allowed: InventoryAssetStatus[] = ['AVAILABLE', 'CHECK_REQUIRED', 'MAINTENANCE', 'BROKEN'];
  const status = allowed.find(value => value === data.status);
  if (data.status !== undefined && (!status || !allowed.includes(asset.status))) {
    throw new BadRequestException('Cambio di stato non consentito per questo asset.');
  }

  return this.prisma.inventoryAsset.update({
    where: { assetCode, status: asset.status },
    data: {
      status,
      name: data.name?.trim(),
      description: data.description?.trim() || null,
      category: data.category?.trim() || null,
      serialNumber: data.serialNumber?.trim() || null,
    },
  });
}
}
