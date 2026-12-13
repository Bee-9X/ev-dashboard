import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

/** The operations overview on the portal's home page (FR MON 001, spec 13.1). */
@Module({
    controllers: [DashboardController],
    providers: [DashboardService],
})
export class DashboardModule {}
