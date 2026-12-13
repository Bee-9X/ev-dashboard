import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsUUID } from 'class-validator';
import { SESSION_STATUSES, SessionStatus } from '../sessions/sessions.dto';

export const REPORT_KINDS = ['sessions', 'energy', 'uptime'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const ENERGY_GROUPS = ['station', 'charger', 'day'] as const;
export type EnergyGroup = (typeof ENERGY_GROUPS)[number];

/** The period and filters every report takes (FR REP 004). */
export class ReportQueryDto {
    @ApiProperty({ description: 'From this time (inclusive), ISO 8601' })
    @IsISO8601()
    from!: string;

    @ApiProperty({ description: 'Before this time (exclusive), ISO 8601; at most 400 days after from' })
    @IsISO8601()
    to!: string;

    @ApiPropertyOptional() @IsOptional() @IsUUID() networkId?: string;
    @ApiPropertyOptional() @IsOptional() @IsUUID() stationId?: string;
    @ApiPropertyOptional({ description: 'Charger (EVSE) id' }) @IsOptional() @IsUUID() evseId?: string;

    @ApiPropertyOptional({ enum: SESSION_STATUSES, description: 'Sessions report: only sessions with this status' })
    @IsOptional() @IsIn(SESSION_STATUSES)
    status?: SessionStatus;

    @ApiPropertyOptional({ enum: ENERGY_GROUPS, default: 'station', description: 'Energy report: one row per station, charger or day' })
    @IsOptional() @IsIn(ENERGY_GROUPS)
    groupBy?: EnergyGroup;
}
