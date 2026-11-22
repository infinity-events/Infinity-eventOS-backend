import { Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InventoryService } from '../inventory/inventory.service';
import { TelegramMiniAppGuard } from './telegram-mini-app.guard';

@Controller('telegram/warehouse')
@UseGuards(TelegramMiniAppGuard)
export class TelegramMiniAppController {
  constructor(private readonly inventory: InventoryService) {}
  @Get('overview') overview() { return this.inventory.getStats(); }
  @Get('assets') assets() { return this.inventory.getAssets(); }
  @Get('movements') movements() { return this.inventory.getMovements(); }
  @Post('assets/:assetCode/return') return(@Param('assetCode') code: string, @Req() req: any) { return this.inventory.returnAsset(code, req.user.id); }
}
