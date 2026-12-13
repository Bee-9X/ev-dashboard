import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessContext } from '../access/access-context';
import { Access, RequirePermissions } from '../access/decorators';
import { P } from '../access/permissions';
import { AssigneeQueryDto, CreateTicketDto, TicketCommentDto, TicketListQueryDto, UpdateTicketDto } from './tickets.dto';
import { PersonRef, TicketDetailView, TicketPage, TicketsService } from './tickets.service';

/** Maintenance tickets (FR SUP 002): raise, assign, update and close fault and repair records. */
@ApiTags('Maintenance tickets')
@ApiBearerAuth()
@Controller('tickets')
export class TicketsController {
    constructor(private readonly tickets: TicketsService) {}

    @Get()
    @RequirePermissions(P.TICKET_READ)
    @ApiOperation({ summary: 'Tickets in your scope: open and in progress first, most urgent first; with counts by status' })
    list(@Access() ctx: AccessContext, @Query() q: TicketListQueryDto): Promise<TicketPage> {
        return this.tickets.list(ctx, q);
    }

    @Get('assignees')
    @RequirePermissions(P.TICKET_READ)
    @ApiOperation({ summary: 'Who a ticket at this station can be assigned to' })
    assignees(@Access() ctx: AccessContext, @Query() q: AssigneeQueryDto): Promise<PersonRef[]> {
        return this.tickets.assignees(ctx, q.stationId);
    }

    @Get(':id')
    @RequirePermissions(P.TICKET_READ)
    @ApiOperation({ summary: 'A ticket with its timeline' })
    get(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string): Promise<TicketDetailView> {
        return this.tickets.get(ctx, id);
    }

    @Post()
    @RequirePermissions(P.TICKET_MANAGE)
    @ApiOperation({ summary: 'Raise a ticket for a station, charger or outage; the assignee is emailed' })
    create(@Access() ctx: AccessContext, @Body() dto: CreateTicketDto): Promise<TicketDetailView> {
        return this.tickets.create(ctx, dto);
    }

    @Patch(':id')
    @RequirePermissions(P.TICKET_MANAGE)
    @ApiOperation({ summary: 'Change details, priority, assignee or status; closing needs a resolution' })
    update(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTicketDto): Promise<TicketDetailView> {
        return this.tickets.update(ctx, id, dto);
    }

    @Post(':id/comments')
    @RequirePermissions(P.TICKET_MANAGE)
    @ApiOperation({ summary: 'Add a comment to the timeline' })
    comment(@Access() ctx: AccessContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TicketCommentDto): Promise<TicketDetailView> {
        return this.tickets.comment(ctx, id, dto.body);
    }
}
