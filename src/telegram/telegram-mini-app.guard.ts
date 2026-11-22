import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { TelegramService } from './telegram.service';
import { validateTelegramInitData } from './telegram-init-data';

@Injectable()
export class TelegramMiniAppGuard implements CanActivate {
  constructor(private readonly telegram: TelegramService) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    const data = validateTelegramInitData(request.headers['x-telegram-init-data'], process.env.TELEGRAM_BOT_TOKEN);
    const account = await this.telegram.getAccount(data.user.id);
    request.telegramUser = data.user;
    request.user = account.user;
    return true;
  }
}
