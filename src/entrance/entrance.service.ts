import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EntranceAction, EntranceMethod, Prisma, TicketStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  EntranceManualDto,
  EntranceNfcDto,
  EntranceQrDto,
  SyncEntranceDto,
} from './dto/entrance.dto';

const entranceTicketInclude = { user: true, wristband: true } as const;
type EntranceTicket = Prisma.TicketGetPayload<{
  include: typeof entranceTicketInclude;
}>;
type EntranceMetadata = {
  gate?: string;
  device?: string;
  operationId?: string;
  operatorId?: string;
  scannedAt?: Date;
};

@Injectable()
export class EntranceService {

  constructor(
    private prisma: PrismaService
  ) {}


  async checkQr(dto: EntranceQrDto) {

    const code = this.normalizeQrCode(dto.code);

    const ticket = await this.prisma.ticket.findFirst({

        where:{
          festivalId:dto.festivalId,
          code,
          paymentStatus:'PAID'
      },

      include:{
        user:true,
        wristband:true
      }

    });


    if(!ticket){
      throw new NotFoundException(
        "Biglietto non valido"
      );
    }


    return this.registerEntrance(
      ticket,
      EntranceMethod.QR,
      dto
    );

  }

  /** Accept the plain ticket code as well as common QR payload formats. */
  private normalizeQrCode(value: string) {
    const raw = String(value ?? '').trim();
    if (!raw) return raw;

    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'string') return parsed.trim();
      const candidate = parsed?.code ?? parsed?.ticketCode ?? parsed?.ticket?.code ?? parsed?.value;
      if (candidate) return String(candidate).trim();
    } catch {}

    try {
      const url = new URL(raw);
      for (const key of ['code', 'ticket', 'ticketCode', 'ticket_code']) {
        const candidate = url.searchParams.get(key);
        if (candidate) return candidate.trim();
      }
      const lastSegment = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
      if (lastSegment.startsWith('VF-')) return lastSegment;
    } catch {}

    const ticketCode = raw.match(/VF-\d{4}-[A-Z0-9]{6}/i)?.[0];
    return ticketCode ?? raw;
  }



  async checkNfc(dto: EntranceNfcDto) {


    const wristband =
      await this.prisma.wristband.findFirst({

        where:{
          festivalId:dto.festivalId,

          OR:[
            {
              uid:dto.uid
            },
            {
              code:dto.uid
            },
            {
              activationCode:dto.uid
            }
          ]
        },


        include:{
          ticket:{
            include:{
              user:true,
              wristband:true
            }
          }
        }

      });



    if(!wristband){

      throw new NotFoundException(
        "Braccialetto non trovato"
      );

    }



    if(!wristband.activated){

      throw new BadRequestException(
        "Braccialetto non attivato"
      );

    }



    if(!wristband.ticket){

      throw new BadRequestException(
        "Nessun biglietto associato"
      );

    }



    return this.registerEntrance(
      wristband.ticket,
      EntranceMethod.NFC,
      dto,
      wristband.id
    );

  }




  async checkManual(dto: EntranceManualDto){


    const ticket =
      await this.prisma.ticket.findFirst({

        where:{

          festivalId:dto.festivalId,
          paymentStatus:'PAID',


          OR:[

            {
              code:dto.query
            },


            {
              user:{
                email:{
                  contains:dto.query,
                  mode:'insensitive'
                }
              }
            },


            {
              user:{
                firstName:{
                  contains:dto.query,
                  mode:'insensitive'
                }
              }
            },


            {
              user:{
                lastName:{
                  contains:dto.query,
                  mode:'insensitive'
                }
              }
            }

          ]

        },


        include:{
          user:true,
          wristband:true
        }

      });



    if(!ticket){

      throw new NotFoundException(
        "Partecipante non trovato"
      );

    }



    return this.registerEntrance(
      ticket,
      EntranceMethod.MANUAL,
      dto
    );

  }





  async offlineSnapshot(festivalId: string, operatorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const festival = await this.ownedFestival(tx, festivalId, operatorId);
      const downloadedAt = new Date();
      const tickets = await tx.ticket.findMany({
        where: { festivalId, paymentStatus: 'PAID', status: { not: TicketStatus.CANCELLED } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          festivalId: true,
          code: true,
          type: true,
          status: true,
          user: { select: { firstName: true, lastName: true, email: true } },
          wristband: {
            select: { id: true, festivalId: true, uid: true, code: true, activated: true },
          },
          entranceLogs: {
            where: { action: EntranceAction.ENTRY },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true, method: true, action: true, createdAt: true },
          },
        },
      });

      return { festival, downloadedAt, tickets };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async syncOfflineEntrance(festivalId: string, operatorId: string, dto: SyncEntranceDto) {
    const scannedAt = new Date(dto.scannedAt);
    if (!Number.isFinite(scannedAt.getTime())) {
      throw new BadRequestException('Data ingresso non valida');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.ownedFestival(tx, festivalId, operatorId);
      const ticket = await this.lockTicket(tx, dto.ticketId, festivalId);
      if (!ticket) return { status: 'rejected', reason: 'Biglietto non più disponibile' };
      const existing = await this.findEntry(tx, ticket.id);
      if (existing) {
        return {
          status: existing.id === dto.operationId ? 'accepted' : 'conflict',
          logId: existing.id,
          method: existing.method,
          scannedAt: existing.createdAt,
        };
      }

      if (ticket.status === TicketStatus.CANCELLED || ticket.paymentStatus !== 'PAID') {
        return { status: 'rejected', reason: 'Biglietto annullato o pagamento non valido' };
      }

      if (dto.method === EntranceMethod.NFC && (
        !ticket.wristband?.activated || ticket.wristband.id !== dto.wristbandId ||
        ticket.wristband.festivalId !== festivalId
      )) {
        return { status: 'rejected', reason: 'Braccialetto non più valido per questo biglietto' };
      }

      const log = await this.createEntry(tx, ticket, dto.method, {
        operationId: dto.operationId,
        operatorId,
        scannedAt: new Date(Math.min(scannedAt.getTime(), Date.now())),
      });
      return { status: 'accepted', logId: log.id, method: log.method, scannedAt: log.createdAt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async ownedFestival(tx: Prisma.TransactionClient, id: string, ownerId: string) {
    const festival = await tx.festival.findFirst({
      where: { id, ownerId },
      select: { id: true, name: true },
    });
    if (!festival) throw new NotFoundException('Festival non trovato');
    return festival;
  }

  private async registerEntrance(
    matchedTicket: EntranceTicket,
    method: EntranceMethod,
    dto: EntranceMetadata,
    wristbandId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const ticket = await this.lockTicket(tx, matchedTicket.id, matchedTicket.festivalId);
      if (!ticket) throw new NotFoundException('Biglietto non valido');
      if (ticket.status === TicketStatus.CANCELLED) {
        throw new BadRequestException('Biglietto annullato');
      }

      if (wristbandId) {
        if (ticket.wristband?.id !== wristbandId || ticket.wristband.festivalId !== ticket.festivalId) {
          throw new BadRequestException('Nessun biglietto associato');
        }
        if (!ticket.wristband.activated) {
          throw new BadRequestException('Braccialetto non attivato');
        }
      } else if (ticket.paymentStatus !== 'PAID') {
        throw new NotFoundException('Biglietto non valido');
      }

      const existing = await this.findEntry(tx, ticket.id);
      if (existing) {
        const retry = existing.id === dto.operationId;
        return {
          valid: true,
          allowed: retry,
          alreadyChecked: !retry,
          reason: retry ? 'VALID' : 'ALREADY_ENTERED',
          log: existing,
          ticket,
        };
      }

      const log = await this.createEntry(tx, ticket, method, dto);
      return { valid: true, allowed: true, alreadyChecked: false, reason: 'VALID', log, ticket };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private async lockTicket(tx: Prisma.TransactionClient, id: string, festivalId: string) {
    // All admission paths lock the same ticket before checking for an entry.
    await tx.$queryRaw`SELECT id FROM "Ticket" WHERE id = ${id} AND "festivalId" = ${festivalId} FOR UPDATE`;
    const ticket = await tx.ticket.findFirst({
      where: { id, festivalId },
      include: entranceTicketInclude,
    });
    return ticket;
  }

  private findEntry(tx: Prisma.TransactionClient, ticketId: string) {
    return tx.entranceLog.findFirst({
      where: { ticketId, action: EntranceAction.ENTRY },
      orderBy: { createdAt: 'desc' },
    });
  }

  private createEntry(
    tx: Prisma.TransactionClient,
    ticket: EntranceTicket,
    method: EntranceMethod,
    dto: EntranceMetadata,
  ) {
    return tx.entranceLog.create({
      data: {
        id: dto.operationId,
        festivalId: ticket.festivalId,
        ticketId: ticket.id,
        userId: ticket.userId,
        wristbandId: ticket.wristband?.id,
        operatorId: dto.operatorId,
        method,
        action: EntranceAction.ENTRY,
        gate: dto.gate,
        device: dto.device,
        createdAt: dto.scannedAt,
      },
      include: { ticket: true, user: true, wristband: true },
    });
  }

  async logs(
    festivalId:string
  ){


    return this.prisma.entranceLog.findMany({

      where:{
        festivalId
      },


      orderBy:{
        createdAt:'desc'
      },


      take:100,


      include:{

        ticket:true,

        user:true,

        wristband:true,

        operator:true

      }

    });


  }






  async stats(
    festivalId:string
  ){


    const total =
      await this.prisma.ticket.count({

        where:{

          festivalId,


          status:{
            not:TicketStatus.CANCELLED
          }

        }

      });




    const inside =
      await this.prisma.entranceLog.count({

        where:{

          festivalId,

          action:EntranceAction.ENTRY

        }

      });




    return {

      totalTickets:total,

      inside,

      waiting:
      Math.max(total-inside,0)

    };


  }


}
