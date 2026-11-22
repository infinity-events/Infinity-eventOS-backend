import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

export type TelegramInitUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
};

export type ValidatedTelegramInitData = {
  user: TelegramInitUser;
  authDate: number;
};

export function validateTelegramInitData(
  rawInitData: string | undefined,
  botToken: string | undefined,
  maxAgeSeconds = 300,
): ValidatedTelegramInitData {
  if (!rawInitData || !botToken) {
    throw new UnauthorizedException('Telegram Mini App non configurata');
  }

  const params = new URLSearchParams(rawInitData);
  const receivedHash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  const userJson = params.get('user');

  if (!receivedHash || !Number.isFinite(authDate) || !userJson) {
    throw new BadRequestException('initData Telegram incompleta');
  }

  if (Math.abs(Math.floor(Date.now() / 1000) - authDate) > maxAgeSeconds) {
    throw new UnauthorizedException('initData Telegram scaduta');
  }

  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHash = createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const expected = Buffer.from(expectedHash, 'hex');
  const received = Buffer.from(receivedHash, 'hex');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw new UnauthorizedException('initData Telegram non valida');
  }

  let user: TelegramInitUser;
  try {
    user = JSON.parse(userJson) as TelegramInitUser;
  } catch {
    throw new BadRequestException('Utente Telegram non valido');
  }
  if (!user?.id) throw new BadRequestException('Utente Telegram mancante');
  return { user, authDate };
}
