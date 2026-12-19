import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_PRICE = 1_000_000;

export class NetworkQueryDto {
    @ApiProperty() @IsUUID() networkId!: string;
}

export class SetPriceDto {
    @ApiProperty() @IsUUID() networkId!: string;
    @ApiPropertyOptional({ description: 'Only this station; left out: the whole network' }) @IsOptional() @IsUUID() stationId?: string;

    @ApiProperty({ description: "In the network's currency, at most 2 decimals" })
    @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(MAX_PRICE)
    pricePerKwh!: number;

    @ApiProperty({ description: 'Per session; 0 for none' })
    @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(MAX_PRICE)
    startFee!: number;
}

export class OfferDto {
    @ApiProperty() @IsUUID() networkId!: string;
    @ApiPropertyOptional({ description: 'Only this station; left out: every station of the network' }) @IsOptional() @IsUUID() stationId?: string;
    @ApiProperty() @IsString() @Transform(trim) @Length(1, 80) name!: string;
    @ApiProperty({ minimum: 1, maximum: 100 }) @IsInt() @Min(1) @Max(100) percentOff!: number;

    @ApiPropertyOptional({ default: true, description: "Only for drivers who scan the connector's QR sticker first; false: for everyone" })
    @IsOptional() @IsBoolean()
    requiresScan?: boolean;

    @ApiProperty({ description: 'First day, YYYY-MM-DD, in local time' })
    @Matches(DATE, { message: 'startsOn must be a date, YYYY-MM-DD' })
    startsOn!: string;

    @ApiPropertyOptional({ description: 'Last day (inclusive)' })
    @IsOptional() @Matches(DATE, { message: 'endsOn must be a date, YYYY-MM-DD' })
    endsOn?: string;

    @ApiProperty({ type: [Number], description: 'Weekdays, 1 = Monday … 7 = Sunday' })
    @IsArray() @ArrayMinSize(1) @ArrayMaxSize(7) @ArrayUnique() @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true })
    days!: number[];

    @ApiPropertyOptional({ description: 'HH:MM, with toTime. Later than toTime: past midnight' })
    @IsOptional() @Matches(TIME, { message: 'fromTime must be a time, HH:MM' })
    fromTime?: string;

    @ApiPropertyOptional() @IsOptional() @Matches(TIME, { message: 'toTime must be a time, HH:MM' }) toTime?: string;
}
