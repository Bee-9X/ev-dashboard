import { Module } from '@nestjs/common';
import { LiveController } from './live.controller';
import { LiveHub } from './live.hub';

/** Live updates to the portal (FR MON 005, E3.7). */
@Module({
    controllers: [LiveController],
    providers: [LiveHub],
    exports: [LiveHub],
})
export class LiveModule {}
