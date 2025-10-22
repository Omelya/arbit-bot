import { EventEmitter } from 'events';
import { INotificationResult } from '../../types/notification';
import { ArbitrageOpportunity } from '../../types';
import TelegramBot from 'node-telegram-bot-api';
import { TelegramConfig } from '../../types/telegram';
import {createChildLogger} from "../../utils/logger";

const logger = createChildLogger(__filename);

interface QueueItem {
    message: string;
    resolve: (value: INotificationResult) => void;
    reject: (reason: any) => void;
    attempts: number;
}

export class TelegramNotificationService extends EventEmitter {
    private telegram: TelegramBot;
    private readonly adminChatId: string;
    private queue: QueueItem[] = [];
    private isProcessing: boolean = false;
    private readonly maxAttempts: number = 3;
    private readonly delayBetweenMessages: number = 1100;

    public constructor(config: TelegramConfig) {
        super();

        this.telegram = new TelegramBot(config.token, { polling: config.polling });
        this.adminChatId = config.admin_chat_id;
    }

    public sendAlert(title: string, message: string): Promise<INotificationResult> {
        const formattedMessage = `<b>${title}</b>\n\n${message}`;
        return this.send(formattedMessage);
    }

    public async sendArbitrageNotification(opportunity: ArbitrageOpportunity): Promise<INotificationResult> {
        const message =
            `<b>🔔 Arbitrage Opportunity</b>\n\n` +
            `<b>Symbol:</b> ${opportunity.symbol}\n` +
            `<b>Buy:</b> ${opportunity.buyExchange} @ ${opportunity.buyPrice}\n` +
            `<b>Sell:</b> ${opportunity.sellExchange} @ ${opportunity.sellPrice}\n` +
            `<b>Profit:</b> ${opportunity.profitPercent}%\n` +
            `<b>Slippage:</b> buy ${opportunity.buySlippage}%, sell ${opportunity.sellSlippage}%\n` +
            `<b>Spread:</b> ${opportunity.spreadImpact}%\n` +
            `<b>Volume:</b> ${opportunity.volume}`;

        return this.send(message);
    }

    private send(message: string): Promise<INotificationResult> {
        return new Promise((resolve, reject) => {
            this.queue.push({
                message,
                resolve,
                reject,
                attempts: 0,
            });

            if (!this.isProcessing) {
                this.processQueue();
            }
        });
    }

    private async processQueue(): Promise<void> {
        if (this.isProcessing || this.queue.length === 0) {
            return;
        }

        this.isProcessing = true;

        while (this.queue.length > 0) {
            const item = this.queue[0];

            try {
                await this.telegram.sendMessage(
                    this.adminChatId,
                    item.message,
                    { parse_mode: 'HTML' },
                );

                item.resolve({
                    success: true,
                    errors: {},
                });

                this.queue.shift();

                if (this.queue.length > 0) {
                    await this.delay(this.delayBetweenMessages);
                }
            } catch (error: any) {
                const isRateLimitError = error.response?.statusCode === 429;
                const retryAfter = error.response?.body?.parameters?.retry_after;

                if (isRateLimitError && item.attempts < this.maxAttempts) {
                    const waitTime = (retryAfter || 1) * 1000;
                    logger.warn(`Rate limit hit, waiting ${waitTime}ms`);

                    item.attempts++;
                    await this.delay(waitTime);
                } else if (item.attempts < this.maxAttempts && this.isRetriableError(error)) {
                    item.attempts++;

                    const backoffTime = Math.pow(2, item.attempts) * 1000;
                    logger.warn(`Retrying message (attempt ${item.attempts}/${this.maxAttempts}) after ${backoffTime}ms`);

                    await this.delay(backoffTime);
                } else {
                    logger.error('Failed to send message:', error);

                    item.resolve({
                        success: false,
                        errors: { telegram: error.message },
                    });

                    this.queue.shift();
                }
            }
        }

        this.isProcessing = false;
    }

    private isRetriableError(error: any): boolean {
        const retriableCodes = [500, 502, 503, 504];
        return retriableCodes.includes(error.response?.statusCode);
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    public getQueueLength(): number {
        return this.queue.length;
    }
}
