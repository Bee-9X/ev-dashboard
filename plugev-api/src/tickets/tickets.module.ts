import { Module } from '@nestjs/common';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';

/** Maintenance tickets (FR SUP 002). */
@Module({
    controllers: [TicketsController],
    providers: [TicketsService],
})
export class TicketsModule {}
