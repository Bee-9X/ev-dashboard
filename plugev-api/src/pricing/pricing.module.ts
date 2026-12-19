import { Module } from '@nestjs/common';
import { OffersController, PricingController, PublicConnectorsController } from './pricing.controller';
import { PricingService } from './pricing.service';

/** Prices, QR offers, and the public page behind a connector's QR sticker. */
@Module({
    controllers: [PricingController, OffersController, PublicConnectorsController],
    providers: [PricingService],
})
export class PricingModule {}
