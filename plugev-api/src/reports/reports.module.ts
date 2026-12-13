import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** Operational reports with CSV export (FR REP 001–004, AC 10). */
@Module({
    controllers: [ReportsController],
    providers: [ReportsService],
})
export class ReportsModule {}
