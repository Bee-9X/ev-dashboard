import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { AccessContext } from '../access/access-context';
import { Access, RequirePermissions } from '../access/decorators';
import { P } from '../access/permissions';
import { Page, PageQueryDto } from '../common/pagination';
import { AUDIT_AREAS, AuditRecordView, AuditService } from './audit.service';

class AuditQueryDto extends PageQueryDto {
    @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) action?: string;
    @ApiPropertyOptional({ enum: AUDIT_AREAS, description: 'Actions of one kind of resource, e.g. evse for evse.*' })
    @IsOptional() @IsIn(AUDIT_AREAS) area?: string;
    @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) resourceType?: string;
    @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) resourceId?: string;
    @ApiPropertyOptional() @IsOptional() @IsUUID() actorUserId?: string;
    @ApiPropertyOptional({ description: 'Part of the name or email of who did it' }) @IsOptional() @IsString() @MaxLength(100) actor?: string;
    @ApiPropertyOptional() @IsOptional() @IsUUID() networkId?: string;
    @ApiPropertyOptional() @IsOptional() @IsUUID() stationId?: string;
    @ApiPropertyOptional({ enum: ['success', 'denied', 'failure'] })
    @IsOptional() @IsIn(['success', 'denied', 'failure']) outcome?: string;
    @ApiPropertyOptional({ description: 'From this time (inclusive), ISO 8601' }) @IsOptional() @IsISO8601() from?: string;
    @ApiPropertyOptional({ description: 'Before this time (exclusive), ISO 8601' }) @IsOptional() @IsISO8601() to?: string;
}

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
    constructor(private readonly audit: AuditService) {}

    /** Super Admin sees everything; Network Admin sees records of their own network(s). */
    @Get()
    @RequirePermissions(P.AUDIT_READ)
    @ApiOperation({ summary: 'Who did what, when and with what outcome; newest first' })
    list(@Access() ctx: AccessContext, @Query() q: AuditQueryDto): Promise<Page<AuditRecordView>> {
        return this.audit.list(ctx, q);
    }
}
