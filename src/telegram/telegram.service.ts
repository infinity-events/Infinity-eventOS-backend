import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramInitUser } from './telegram-init-data';

@Injectable()
export class TelegramService {
  constructor(private readonly prisma: PrismaService) {}

  private get botToken() {
    return process.env.TELEGRAM_BOT_TOKEN?.trim();
  }

  private async telegramApi(method: string, payload: Record<string, unknown>) {
    if (!this.botToken) throw new Error('TELEGRAM_BOT_TOKEN non configurato');
    const response = await fetch(`https://api.telegram.org/bot${this.botToken}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = await response.json() as { ok?: boolean; description?: string; result?: unknown };
    if (!response.ok || !result.ok) throw new Error(result.description || `Telegram API ${response.status}`);
    return result.result;
  }

  async createLinkToken(userId: string) {
    const token = randomBytes(24).toString('base64url');
    await this.prisma.telegramLinkToken.create({
      data: { userId, tokenHash: this.hash(token), expiresAt: new Date(Date.now() + 15 * 60 * 1000) },
    });
    return { token, expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
  }

  async consumeLinkToken(token: string, telegramUser: TelegramInitUser) {
    const link = await this.prisma.telegramLinkToken.findFirst({
      where: { tokenHash: this.hash(token), usedAt: null, expiresAt: { gt: new Date() } },
    });
    if (!link) throw new UnauthorizedException('Codice di collegamento non valido o scaduto');
    const existing = await this.prisma.telegramAccount.findUnique({ where: { telegramUserId: String(telegramUser.id) } });
    if (existing && existing.userId !== link.userId) throw new ConflictException('Questo account Telegram è già collegato');
    const existingForUser = await this.prisma.telegramAccount.findUnique({ where: { userId: link.userId } });
    if (existingForUser && existingForUser.telegramUserId !== String(telegramUser.id)) throw new ConflictException('Questo utente Infinity ha già un account Telegram collegato');
    const account = await this.prisma.$transaction(async (tx) => {
      await tx.telegramLinkToken.update({ where: { id: link.id }, data: { usedAt: new Date() } });
      return tx.telegramAccount.upsert({
        where: { telegramUserId: String(telegramUser.id) },
        update: { username: telegramUser.username, firstName: telegramUser.first_name, lastName: telegramUser.last_name, lastSeenAt: new Date(), userId: link.userId },
        create: { telegramUserId: String(telegramUser.id), username: telegramUser.username, firstName: telegramUser.first_name, lastName: telegramUser.last_name, userId: link.userId },
      });
    });
    return account;
  }

  async getAccount(telegramUserId: number) {
    const account = await this.prisma.telegramAccount.findUnique({ where: { telegramUserId: String(telegramUserId) }, include: { user: true } });
    if (!account) throw new UnauthorizedException('Account Telegram non collegato');
    if (account.user.role !== 'ADMIN') throw new UnauthorizedException('Il tuo account non ha accesso al magazzino');
    await this.prisma.telegramAccount.update({ where: { id: account.id }, data: { lastSeenAt: new Date() } });
    return account;
  }

  async sendMessage(chatId: string, text: string, replyMarkup?: Record<string, unknown>) {
    return this.telegramApi('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_notification: false, ...(replyMarkup && { reply_markup: replyMarkup }) });
  }

  async notifyLinkedUser(userId: string, text: string) {
    const account = await this.prisma.telegramAccount.findUnique({ where: { userId } });
    if (!account) return { delivered: false, reason: 'not_linked' };
    await this.sendMessage(account.telegramUserId, text);
    return { delivered: true };
  }

  async notifyAdmins(text: string) {
    const accounts = await this.prisma.telegramAccount.findMany({
      where: { user: { role: 'ADMIN' } },
      select: { telegramUserId: true },
    });
    const results = await Promise.allSettled(
      accounts.map((account) => this.sendMessage(account.telegramUserId, text)),
    );
    return {
      delivered: results.filter((result) => result.status === 'fulfilled').length,
      attempted: accounts.length,
    };
  }

  escapeHtml(value: string | undefined | null) {
    return String(value ?? '—').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[character] || character));
  }

  async handleUpdate(update: any) {
    const message = update?.message;
    if (!message?.chat?.id) return;
    const text = String(message.text || '').trim();
    const [rawCommand, argument] = text.split(/\s+/, 2);
    const command = rawCommand?.split('@')[0].toLowerCase();
    const chatId = String(message.chat.id);
    if (command === '/start' || command === '/help') {
      await this.sendMessage(chatId, '<b>Infinity Warehouse Bot</b>\nGestisci il magazzino Infinity EventOS in una Mini App sicura.\n\nUsa /link CODICE per collegare il tuo account, poi apri il magazzino.', this.mainKeyboard());
      return;
    }
    if (command === '/link' && argument) {
      try { await this.consumeLinkToken(argument, message.from); await this.sendMessage(chatId, 'Account collegato. Ora puoi aprire la Mini App del magazzino.', this.mainKeyboard()); }
      catch (error) { await this.sendMessage(chatId, `Collegamento non riuscito: ${(error as Error).message}`); }
      return;
    }
    await this.sendMessage(chatId, 'Usa /start per visualizzare le azioni disponibili.', this.mainKeyboard());
  }

  async setWebhook() {
    const url = process.env.TELEGRAM_WEBHOOK_URL;
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!url) throw new Error('TELEGRAM_WEBHOOK_URL non configurato');
    return this.telegramApi('setWebhook', { url, ...(secret && { secret_token: secret }), allowed_updates: ['message', 'callback_query'] });
  }

  mainKeyboard() {
    const url = process.env.TELEGRAM_MINI_APP_URL;
    return url ? { inline_keyboard: [[{ text: 'Apri Infinity Warehouse', web_app: { url } }]] } : undefined;
  }

  private hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
}
