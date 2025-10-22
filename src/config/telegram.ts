import { TelegramConfig as TelegramConfigType } from '../types/telegram';

export const TelegramConfig: TelegramConfigType = {
    token: process.env.TELEGRAM_BOT_TOKEN ?? '',
    admin_chat_id: process.env.TELEGRAM_ADMIN_ID ?? '',
    polling: process.env.TELEGRAM_POLLING === 'true',
};
