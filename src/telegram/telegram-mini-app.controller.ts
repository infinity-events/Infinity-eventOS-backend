import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { InventoryService } from '../inventory/inventory.service';
import { TelegramMiniAppGuard } from './telegram-mini-app.guard';

@Controller('telegram/warehouse')
@UseGuards(TelegramMiniAppGuard)
export class TelegramMiniAppController {
  constructor(private readonly inventory: InventoryService) {}
  @Get('overview') overview() { return this.inventory.getStats(); }
  @Get('assets') assets() { return this.inventory.getAssets(); }
  @Get('assets/:assetCode') asset(@Param('assetCode') code: string) { return this.inventory.getAssetByCode(code); }
  @Get('movements') movements() { return this.inventory.getMovements(); }
  @Get('rentals') rentals() { return this.inventory.getRentals(); }
  @Post('rentals') createRental(@Body() body: { assetCodes: string[]; customerName: string; customerCompany?: string; customerEmail?: string; customerPhone?: string; notes?: string; expectedReturnAt?: string }, @Req() req: any) {
    return this.inventory.createRental(body, req.user.id);
  }
  @Post('assets/:assetCode/return') return(@Param('assetCode') code: string, @Req() req: any) { return this.inventory.returnAsset(code, req.user.id); }
  @Patch('assets/:assetCode') update(@Param('assetCode') code: string, @Body() body: { name?: string; description?: string; category?: string; serialNumber?: string }) { return this.inventory.updateAsset(code, body); }
  @Delete('assets/:assetCode') delete(@Param('assetCode') code: string) { return this.inventory.deleteAsset(code); }
}
