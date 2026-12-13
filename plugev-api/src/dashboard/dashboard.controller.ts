import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessContext } from '../access/access-context';
import { Access, RequirePermissions } from '../access/decorators';
import { P } from '../access/permissions';
import { DashboardService, DashboardView } from './dashboard.service';

/** The operations overview on the portal's home page (FR MON 001, spec 13.1). */
@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
    constructor(private readonly dashboard: DashboardService) {}

    @Get()
    @RequirePermissions(P.STATION_READ)
    @ApiOperation({ summary: 'Stations, chargers, connectors and charging now and today, within your scope; what needs attention' })
    overview(@Access() ctx: AccessContext): Promise<DashboardView> {
        return this.dashboard.overview(ctx);
    }
}
