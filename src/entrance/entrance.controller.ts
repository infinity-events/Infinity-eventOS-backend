import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import {
  EntranceManualDto,
  EntranceNfcDto,
  EntranceQrDto,
  SyncEntranceDto,
} from './dto/entrance.dto';
import { EntranceService } from './entrance.service';

@Controller('entrance')
export class EntranceController {
  constructor(private service: EntranceService) {}

  @Post('qr')
  checkQr(@Body() dto: EntranceQrDto) {
    return this.service.checkQr(dto);
  }

  @Post('nfc')
  checkNfc(@Body() dto: EntranceNfcDto) {
    return this.service.checkNfc(dto);
  }

  @Post('manual')
  checkManual(@Body() dto: EntranceManualDto) {
    return this.service.checkManual(dto);
  }

  @Get('offline/:festivalId')
  @UseGuards(FirebaseAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.AZIENDA, Role.OWNER, Role.STAFF, Role.SECURITY)
  @Header('Cache-Control', 'no-store')
  offlineSnapshot(
    @Param('festivalId') festivalId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.service.offlineSnapshot(festivalId, req.user.id);
  }

  @Post('offline/:festivalId/sync')
  @UseGuards(FirebaseAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.AZIENDA, Role.OWNER, Role.STAFF, Role.SECURITY)
  syncOfflineEntrance(
    @Param('festivalId') festivalId: string,
    @Body() dto: SyncEntranceDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.service.syncOfflineEntrance(festivalId, req.user.id, dto);
  }

  @Get('logs/:festivalId')
  logs(@Param('festivalId') festivalId: string) {
    return this.service.logs(festivalId);
  }

  @Get('stats/:festivalId')
  stats(@Param('festivalId') festivalId: string) {
    return this.service.stats(festivalId);
  }
}
