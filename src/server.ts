import express, { Express } from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { config } from 'dotenv';
import { createChildLogger } from './utils/logger';
import path from 'path';

import { ArbitrageService } from './services/ArbitrageService';
import { WebSocketService } from './services/WebSocketService';
import { apiRoutes } from './routes/api';
import { ExchangeConfig as ExchangeConfigType, ArbitrageConfig } from './types';
import { ExchangeManager } from './services/exchanges/ExchangeManager';
import { TriangularBybitService } from './services/TriangularBybitService';
import { ExchangeConfig } from './config/exchange';
import { SlippageConfig } from './config/slippage';
import { ProfitConfig } from './config/profit';
import { TriangularConfig } from './types/triangular';
import { AutoTradingService } from './services/trading/AutoTradingService';
import { TradingConfiguration } from './config/trading';
import {TelegramNotificationService} from "./services/notification/TelegramNotificationService";
import {TelegramConfig} from "./config/telegram";

config();

const serverLogger = createChildLogger(__filename);

class ArbitBotServer {
    private app: Express;
    private readonly port: number;
    private readonly host: string;
    private exchangeManager?: ExchangeManager;
    private arbitrageService?: ArbitrageService;
    private triangularService?: TriangularBybitService;
    private wsService?: WebSocketService;
    private autoTradingService?: AutoTradingService;
    private telegramNotificationService?: TelegramNotificationService;

    constructor() {
        this.app = express();
        this.port = parseInt(process.env.API_PORT || '3000');
        this.host = process.env.API_HOST || 'localhost';

        this.setupMiddleware();
        this.initializeServices();
        this.setupRoutes();
        this.connectServices();
        this.setupGracefulShutdown();
    }

    private setupMiddleware(): void {
        this.app.set('view engine', 'ejs');
        this.app.set('views', path.join(__dirname, 'views'));

        this.app.use(express.static(path.join(__dirname, 'public')));
        this.app.use(cors());
        this.app.use(morgan('combined'));
        this.app.use(express.json());
    }

    private initializeServices(): void {
        const exchangeConfigs: ExchangeConfigType[] = ExchangeConfig.exchanges;

        const crossConfig: ArbitrageConfig = {
            minProfitPercent: SlippageConfig.minNetProfit.crossExchange,
            maxInvestment: ProfitConfig.maxInvestment,
            minConfidence: ProfitConfig.minConfidence,
            slippageByLiquidity: SlippageConfig.crossExchange.byLiquidity,
        };

        const triangularConfig: TriangularConfig = {
            ...crossConfig,
            maxSlippage: SlippageConfig.triangular.maxTotal,
            maxSlippagePerTrade: SlippageConfig.triangular.maxPerTrade,
        }

        this.exchangeManager = new ExchangeManager(exchangeConfigs);
        this.arbitrageService = new ArbitrageService(crossConfig);
        this.triangularService = new TriangularBybitService(triangularConfig);
        this.wsService = new WebSocketService(Number(process.env.WEBSOCKET_PORT));
        this.telegramNotificationService = new TelegramNotificationService(TelegramConfig);

        this.autoTradingService = new AutoTradingService(
            this.exchangeManager.ccxtExchanges,
            TradingConfiguration,
        );
    }

    private setupRoutes(): void {
        this.app.use(
            '/api',
            apiRoutes(
                this.arbitrageService!,
                this.exchangeManager!,
                this.triangularService!,
                this.wsService!,
                this.autoTradingService!,
            ),
        );

        this.app.get('/ws-status', (_, res) => {
            res.json({
                connected: this.wsService!.getClientCount(),
                port: process.env.WEBSOCKET_PORT,
                status: 'running'
            });
        });

        this.app.get('/', (_, res) => {
            res.render('dashboard', {
                title: 'ArbitBot Dashboard',
                apiBase: `http://${process.env.API_HOST}:${process.env.API_PORT}`,
                wsUrl: `ws://${process.env.API_HOST}:${process.env.WEBSOCKET_PORT}`
            });
        });

        this.app.use((req, res) => {
            res.status(404).json({
                success: false,
                error: 'Endpoint not found',
                path: req.originalUrl,
                available_endpoints: [
                    '/',
                    '/health',
                    '/ws-status',
                    '/api/opportunities',
                    '/api/prices',
                    '/api/stats',
                    '/api/orderbook',
                    '/api/triangular/opportunities',
                    '/api/triangular/stats',
                    '/api/trading/enable',
                    '/api/trading/disable',
                    '/api/trading/stats',
                ],
                timestamp: Date.now()
            });
        });
    }

    private connectServices(): void {
        const exchangeServices = this.exchangeManager!.getAllExchangeServices();

        exchangeServices.forEach((service) => {
            service.on('priceUpdate', (item) => {
                if (service.crossEnabled) {
                    this.arbitrageService!.handlePriceUpdate(item);
                }

                if (service.triangularEnabled) {
                    this.triangularService!.handlePriceUpdate(item);
                }
            });

            service.on('orderBookUpdate', (item) => {
                if (service.crossEnabled) {
                    this.arbitrageService!.handleOrderBookUpdate(item);
                }

                if (service.triangularEnabled) {
                    this.triangularService!.handleOrderBookUpdate(item);
                }
            });

            service.on('orderBookInvalidate', (item) => {
                this.arbitrageService!.handleOrderBookInvalidated(item);
            })

            service.on('maxReconnectAttemptsReached', (exchangeName) => {
                serverLogger.error(`❌ Exchange ${exchangeName} failed to reconnect after maximum attempts`);

                this.wsService!.broadcast('exchange_disconnected', {
                    exchange: exchangeName,
                    timestamp: Date.now()
                });
            });
        });

        this.arbitrageService!.on('opportunityFound', (opportunity) => {
            this.wsService!.broadcast('arbitrage_opportunity', opportunity);

            this.autoTradingService!.handleCrossExchangeOpportunity(opportunity);
        });

        this.arbitrageService!.on('sendOpportunityNotification', (opportunity) => {
            this.telegramNotificationService!.sendArbitrageNotification(opportunity);
        });

        this.triangularService!.on('triangularOpportunity', (opportunity) => {
            this.wsService!.broadcast('triangular_opportunity', opportunity);

            this.autoTradingService!.handleTriangularOpportunity(opportunity);
        });

        this.autoTradingService!.on('tradeCompleted', (trade) => {
            this.wsService!.broadcast('trade_completed', trade);
        });

        this.autoTradingService!.on('tradeError', (error) => {
            this.wsService!.broadcast('trade_error', error);
        });

        this.autoTradingService!.on('emergencyStop', (data) => {
            this.wsService!.broadcast('emergency_stop', data);
        });
    }

    public async start(): Promise<void> {
        try {
            await this.autoTradingService!.initialize();

            this
                .exchangeManager!
                .createWebSockets([
                    'BTC/USDT',
                    'ETH/USDT',
                    'SOL/USDT',
                    'ADA/USDT',
                    'AVAX/USDT',
                    'ETH/BTC',
                    'SOL/BTC',
                    'XRP/USDT',
                    'XRP/BTC',
                    'LTC/USDT',
                    'LTC/BTC',
                ]);

            this.app.listen(this.port, this.host, () => {
                serverLogger.info(`🚀 Server running ${this.host}:${this.port}`);
                serverLogger.info({
                    msg: '⚙️ Auto-Trading Status',
                    enabled: TradingConfiguration.enabled,
                    crossExchange: TradingConfiguration.crossExchange.enabled,
                    triangular: TradingConfiguration.triangular.enabled,
                });
            });
        } catch (error) {
            serverLogger.error({
                msg: '❌ Failed to start server',
                error,
            });

            process.exit(1);
        }
    }

    private setupGracefulShutdown(): void {
        const shutdown = async (signal: string) => {
            serverLogger.info(`\n📴 Received ${signal}, starting graceful shutdown...`);

            try {
                if (this.autoTradingService) {
                    await this.autoTradingService.cleanup();
                }

                if (this.exchangeManager) {
                    await this.exchangeManager.cleanup();
                }

                if (this.wsService) {
                    this.wsService.close();
                }

                serverLogger.info('✅ Graceful shutdown completed');
                process.exit(0);
            } catch (error) {
                serverLogger.error({
                    msg: '❌ Error during shutdown',
                    error,
                });

                process.exit(1);
            }
        };

        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('SIGINT', () => shutdown('SIGINT'));

        process.on('uncaughtException', (error) => {
            serverLogger.error({
                msg: '❌ Uncaught Exception',
                error,
            });

            shutdown('uncaughtException');
        });

        process.on('unhandledRejection', (reason, promise) => {
            serverLogger.error({
                msg: '❌ Unhandled Rejection at',
                error: reason,
                promise,
            });

            shutdown('unhandledRejection');
        });
    }
}

const server = new ArbitBotServer();
server.start();
