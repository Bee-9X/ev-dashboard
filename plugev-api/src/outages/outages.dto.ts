import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { PageQueryDto } from '../common/pagination';

export class NotificationQueryDto extends PageQueryDto {
    @ApiPropertyOptional({ description: 'Only unread notifications' })
    @IsOptional() @Transform(({ value }) => value === true || value === 'true' || value === '1') @IsBoolean()
    unread?: boolean;
}

export class NotificationPreferencesDto {
    @ApiProperty({ description: 'Also email charger alerts (they always appear in the portal)' })
    @IsBoolean()
    email: boolean;
}
