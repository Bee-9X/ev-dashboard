import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { PageQueryDto } from '../common/pagination';

export const TICKET_CATEGORIES = ['fault', 'repair', 'inspection', 'other'] as const;
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const TICKET_STATUSES = ['open', 'in_progress', 'closed'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketStatus = (typeof TICKET_STATUSES)[number];

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class TicketListQueryDto extends PageQueryDto {
    @ApiPropertyOptional({ enum: [...TICKET_STATUSES, 'active'], description: 'active: open or in progress' })
    @IsOptional() @IsIn([...TICKET_STATUSES, 'active'])
    status?: TicketStatus | 'active';

    @ApiPropertyOptional({ enum: TICKET_PRIORITIES }) @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: TicketPriority;
    @ApiPropertyOptional() @IsOptional() @IsUUID() networkId?: string;
    @ApiPropertyOptional() @IsOptional() @IsUUID() stationId?: string;
    @ApiPropertyOptional({ description: 'Charger (EVSE) id' }) @IsOptional() @IsUUID() evseId?: string;

    @ApiPropertyOptional({ description: 'A user id, "me", or "none" for unassigned tickets' })
    @IsOptional() @ValidateIf((_, v) => v !== 'me' && v !== 'none') @IsUUID()
    assignee?: string;

    @ApiPropertyOptional({ description: 'Part of the title, or the ticket number (T-12 or 12)' })
    @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
    q?: string;
}

export class CreateTicketDto {
    @ApiProperty() @IsUUID() stationId!: string;
    @ApiPropertyOptional({ description: 'Charger (EVSE) at the station' }) @IsOptional() @IsUUID() evseId?: string;

    @ApiPropertyOptional({ description: '0 = the charger as a whole' })
    @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(99)
    connectorNumber?: number;

    @ApiPropertyOptional({ description: 'The outage this ticket is about; sets the charger' })
    @IsOptional() @IsUUID()
    outageId?: string;

    @ApiProperty({ enum: TICKET_CATEGORIES }) @IsIn(TICKET_CATEGORIES) category!: TicketCategory;
    @ApiProperty({ enum: TICKET_PRIORITIES }) @IsIn(TICKET_PRIORITIES) priority!: TicketPriority;
    @ApiProperty() @IsString() @Transform(trim) @Length(1, 200) title!: string;
    @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(4000) description?: string;
    @ApiPropertyOptional({ description: 'Who should handle it' }) @IsOptional() @IsUUID() assigneeId?: string;
}

export class UpdateTicketDto {
    @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @Length(1, 200) title?: string;
    @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(4000) description?: string;
    @ApiPropertyOptional({ enum: TICKET_CATEGORIES }) @IsOptional() @IsIn(TICKET_CATEGORIES) category?: TicketCategory;
    @ApiPropertyOptional({ enum: TICKET_PRIORITIES }) @IsOptional() @IsIn(TICKET_PRIORITIES) priority?: TicketPriority;

    @ApiPropertyOptional({ nullable: true, description: 'null to unassign' })
    @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
    assigneeId?: string | null;

    @ApiPropertyOptional({ enum: TICKET_STATUSES, description: 'closed needs a resolution; closed → open reopens' })
    @IsOptional() @IsIn(TICKET_STATUSES)
    status?: TicketStatus;

    @ApiPropertyOptional({ description: 'What was done; required to close' })
    @IsOptional() @IsString() @Transform(trim) @Length(1, 2000)
    resolution?: string;
}

export class TicketCommentDto {
    @ApiProperty() @IsString() @Transform(trim) @Length(1, 4000) body!: string;
}

export class AssigneeQueryDto {
    @ApiProperty() @IsUUID() stationId!: string;
}
