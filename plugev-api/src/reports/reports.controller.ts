import { Controller, Get, Header, Param, ParseEnumPipe, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import type { AccessContext } from '../access/access-context';
import { Access, Authenticated, RequirePermissions } from '../access/decorators';
import { P, Permission } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/errors';
import { REPORT_KINDS, ReportKind, ReportQueryDto } from './reports.dto';
import { EXPORT_ROWS, ReportsService, ReportView, toCsv, VIEW_ROWS } from './reports.service';

/** What a report is about decides who may see it: sessions and energy need session.read, uptime evse.read. */
const READ: Record<ReportKind, Permission> = { sessions: P.SESSION_READ, energy: P.SESSION_READ, uptime: P.EVSE_READ };
const kindPipe = new ParseEnumPipe(Object.fromEntries(REPORT_KINDS.map(k => [k, k])));

/**
 * Operational reports (FR REP 001–004, AC 10), each limited to the caller's networks or stations. Anyone who may read
 * sessions (or chargers, for uptime) may view them; exporting needs report.export as well, and is audited.
 */
@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
    constructor(
        private readonly reports: ReportsService,
        private readonly audit: AuditService,
        private readonly db: DataSource,
    ) {}

    @Get(':kind')
    @Authenticated()
    @ApiParam({ name: 'kind', enum: REPORT_KINDS })
    @ApiOperation({ summary: `A report as a table: sessions, energy (per station, charger or day) or uptime; up to ${VIEW_ROWS} rows` })
    view(@Access() ctx: AccessContext, @Param('kind', kindPipe) kind: ReportKind, @Query() q: ReportQueryDto): Promise<ReportView> {
        if (!ctx.has(READ[kind])) throw Errors.forbidden();
        return this.reports.report(kind, [ctx.scopeFor(READ[kind])], q, VIEW_ROWS);
    }

    @Get(':kind/export')
    @RequirePermissions(P.REPORT_EXPORT)
    @ApiParam({ name: 'kind', enum: REPORT_KINDS })
    @ApiProduces('text/csv')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: `The same report as a CSV file, up to ${EXPORT_ROWS} rows; recorded in the audit log` })
    async export(
        @Access() ctx: AccessContext,
        @Param('kind', kindPipe) kind: ReportKind,
        @Query() q: ReportQueryDto,
        @Res({ passthrough: true }) res: Response,
    ): Promise<string> {
        if (!ctx.has(READ[kind])) throw Errors.forbidden();
        const report = await this.reports.report(kind, [ctx.scopeFor(READ[kind]), ctx.scopeFor(P.REPORT_EXPORT)], q, EXPORT_ROWS);

        // recorded against the network (or station) exported, so that network's admins see it in their audit log
        let networkId = q.networkId ?? null;
        if (!networkId && q.stationId) {
            const [st] = await this.db.query('SELECT network_id FROM stations WHERE id = $1', [q.stationId]) as { network_id: string }[];
            networkId = st?.network_id ?? null;
        }
        const scope = ctx.scopeFor(P.REPORT_EXPORT);
        if (!networkId && !scope.all && scope.networkIds.length === 1) networkId = scope.networkIds[0]!;
        await this.audit.record({
            actor: ctx, action: 'report.export', resourceType: 'report', resourceId: kind,
            networkId, stationId: q.stationId ?? null,
            details: {
                from: report.from, to: report.to, groupBy: report.groupBy, status: q.status ?? null, evseId: q.evseId ?? null,
                rows: report.rows.length, truncated: report.truncated,
            },
        });

        const name = `plugev-${kind}${report.groupBy ? `-by-${report.groupBy}` : ''}-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        return toCsv(report);
    }
}
