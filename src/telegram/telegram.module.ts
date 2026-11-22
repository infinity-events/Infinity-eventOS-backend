import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PrismaModule } from '../prisma/prisma.module';
import { TelegramController } from './telegram.controller';
import { TelegramMiniAppController } from './telegram-mini-app.controller';
import { TelegramMiniAppGuard } from './telegram-mini-app.guard';
import { TelegramService } from './telegram.service';

@Module({ imports: [PrismaModule, AuthModule, forwardRef(() => InventoryModule)], controllers: [TelegramController, TelegramMiniAppController], providers: [TelegramService, TelegramMiniAppGuard], exports: [TelegramService] })
export class TelegramModule {}
