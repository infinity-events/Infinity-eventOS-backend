import { Body, Controller, Headers, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { TelegramService } from './telegram.service';

@Controller('telegram')
export class TelegramController {
  constructor(private readonly telegram: TelegramService) {}

  @Post('webhook')
  async webhook(@Headers('x-telegram-bot-api-secret-token') secret: string, @Body() update: any) {
    if (process.env.TELEGRAM_WEBHOOK_SECRET && secret !== process.env.TELEGRAM_WEBHOOK_SECRET) throw new UnauthorizedException();
    await this.telegram.handleUpdate(update);
    return { ok: true };
  }

  @Post('webhook/register')
  @UseGuards(FirebaseAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  registerWebhook() { return this.telegram.setWebhook(); }

  @Post('link-token')
  @UseGuards(FirebaseAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  createLinkToken(@Req() req: any) { return this.telegram.createLinkToken(req.user.id); }

  @Post('notifications')
  @UseGuards(FirebaseAuthGuard, RolesGuard)
  @Roles(Role.ADMIN)
  notify(@Req() req: any, @Body() body: { text?: string }) {
    if (!body.text?.trim()) throw new UnauthorizedException('Testo notifica mancante');
    return this.telegram.notifyLinkedUser(req.user.id, body.text.trim());
  }
}
