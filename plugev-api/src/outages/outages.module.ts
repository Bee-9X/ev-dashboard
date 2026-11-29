import { Module } from '@nestjs/common';
import { NotificationsController, OutagesController } from './outages.controller';
import { OutageMonitor } from './outage-monitor';
import { OutagesService } from './outages.service';

/** Outage records and alerts to admins (spec 5.4, FR NOT 001, E3.4). */
@Module({
    controllers: [OutagesController, NotificationsController],
    providers: [OutagesService, OutageMonitor],
    exports: [OutageMonitor],
})
export class OutagesModule {}
