import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessContext } from '../access/access-context';
import { Access, Public, RequirePermissions } from '../access/decorators';
import { P } from '../access/permissions';
import { NetworkQueryDto, OfferDto, SetPriceDto } from './pricing.dto';
import { OfferView, PricingService, PricingView, PublicConnectorView } from './pricing.service';

@ApiTags('Prices and offers')
@ApiBearerAuth()
@Controller('pricing')
export class PricingController {
    constructor(private readonly pricing: PricingService) {}

    @Get()
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: "A network's price, and the stations with their own" })
    get(@Access() ctx: AccessContext, @Query() q: NetworkQueryDto): Promise<PricingView> {
        return this.pricing.pricing(ctx, q.networkId);
    }

    @Put()
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: 'Set the price of a network or one station from now on; running sessions keep theirs' })
    set(@Access() ctx: AccessContext, @Body() dto: SetPriceDto): Promise<PricingView> {
        return this.pricing.setPrice(ctx, dto);
    }

    @Delete('stations/:stationId')
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: "Put a station back on its network's price" })
    remove(@Access() ctx: AccessContext, @Param('stationId', ParseUUIDPipe) id: string, @Query() q: NetworkQueryDto): Promise<PricingView> {
        return this.pricing.removeStationPrice(ctx, q.networkId, id);
    }
}

@ApiTags('Prices and offers')
@ApiBearerAuth()
@Controller('offers')
export class OffersController {
    constructor(private readonly pricing: PricingService) {}

    @Get()
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: "A network's offers, newest first, with how often each was used" })
    list(@Access() ctx: AccessContext, @Query() q: NetworkQueryDto): Promise<OfferView[]> {
        return this.pricing.offers(ctx, q.networkId);
    }

    @Post()
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: 'A percentage off at a network or station, on chosen days and times' })
    create(@Access() ctx: AccessContext, @Body() dto: OfferDto): Promise<OfferView> {
        return this.pricing.createOffer(ctx, dto);
    }

    @Put(':id')
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: 'Change an offer; sessions that already started keep what they got' })
    update(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OfferDto): Promise<OfferView> {
        return this.pricing.updateOffer(ctx, id, dto);
    }

    @Post(':id/end')
    @HttpCode(200)
    @RequirePermissions(P.TARIFF_MANAGE)
    @ApiOperation({ summary: 'Stop an offer now' })
    end(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string): Promise<OfferView> {
        return this.pricing.endOffer(ctx, id);
    }
}

/** No sign-in: this is what a driver's phone opens from the sticker. */
@ApiTags('Public')
@Public()
@Controller('public/connectors')
export class PublicConnectorsController {
    constructor(private readonly pricing: PricingService) {}

    @Get(':code')
    @ApiOperation({ summary: "What a connector's QR sticker opens: where it is, whether it is free, the price and any offer" })
    get(@Param('code') code: string): Promise<PublicConnectorView> {
        return this.pricing.publicConnector(code);
    }

    @Post(':code/hold')
    @HttpCode(200)
    @ApiOperation({ summary: 'Hold the running offer for the next session on this connector, for 15 minutes' })
    hold(@Param('code') code: string): Promise<PublicConnectorView> {
        return this.pricing.holdOffer(code);
    }
}
