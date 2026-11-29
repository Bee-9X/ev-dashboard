import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessContext } from '../access/access-context';
import { Access, Authenticated, RequirePermissions } from '../access/decorators';
import { P } from '../access/permissions';
import { Page, PageQueryDto } from '../common/pagination';
import { NotificationPreferencesDto, NotificationQueryDto } from './outages.dto';
import { NotificationPage, OutagesService, OutageView } from './outages.service';

/** A charger's outages: each time it was offline or a connector reported a fault (spec 5.4). */
@ApiTags('EVSEs (chargers)')
@ApiBearerAuth()
@Controller('evses/:evseId/outages')
export class OutagesController {
    constructor(private readonly outages: OutagesService) {}

    @Get()
    @RequirePermissions(P.EVSE_READ)
    @ApiOperation({ summary: 'Outages of a charger, ongoing ones first, then newest first' })
    list(@Access() ctx: AccessContext, @Param('evseId', ParseUUIDPipe) id: string, @Query() q: PageQueryDto): Promise<Page<OutageView>> {
        return this.outages.listForCharger(ctx, id, q);
    }
}

/**
 * The signed-in user's notifications (spec 9.2, FR NOT 001): alerts about the chargers they manage. Network Admins and
 * Station Admins get them; they are also emailed unless the user turns that off.
 */
@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
    constructor(private readonly outages: OutagesService) {}

    @Get()
    @Authenticated()
    @ApiOperation({ summary: 'My notifications, newest first, with the number unread' })
    list(@Access() ctx: AccessContext, @Query() q: NotificationQueryDto): Promise<NotificationPage> {
        return this.outages.notifications(ctx, q);
    }

    @Get('preferences')
    @Authenticated()
    preferences(@Access() ctx: AccessContext): Promise<{ email: boolean }> {
        return this.outages.preferences(ctx);
    }

    @Put('preferences')
    @Authenticated()
    setPreferences(@Access() ctx: AccessContext, @Body() dto: NotificationPreferencesDto): Promise<{ email: boolean }> {
        return this.outages.setPreferences(ctx, dto);
    }

    @Post('read-all')
    @HttpCode(204)
    @Authenticated()
    @ApiNoContentResponse({ description: 'Every notification is marked read' })
    markAllRead(@Access() ctx: AccessContext): Promise<void> {
        return this.outages.markAllRead(ctx);
    }

    @Patch(':id/read')
    @HttpCode(204)
    @Authenticated()
    @ApiNoContentResponse({ description: 'Marked read' })
    markRead(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
        return this.outages.markRead(ctx, id);
    }
}
