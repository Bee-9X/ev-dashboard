import { Controller, Get, Req, Res } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AccessContext } from '../access/access-context';
import { Access, Authenticated } from '../access/decorators';
import { P } from '../access/permissions';
import { AppError, Errors } from '../common/errors';
import { LiveBatch, LiveChange, LiveHub } from './live.hub';

// a comment line now and then keeps proxies (and ngrok) from closing a quiet stream
const KEEPALIVE_MS = 25000;
// streams one user may have open at once (a few tabs); each holds a connection
export const MAX_STREAMS_PER_USER = 8;

/** Whether the user may see this change: the same permissions as the endpoints that show it. */
export function maySee(ctx: AccessContext, c: LiveChange): boolean {
    if (c.kind === 'notification') return c.userId === ctx.userId;
    const permission = c.kind === 'session' ? P.SESSION_READ : c.kind === 'ticket' ? P.TICKET_READ : P.EVSE_READ;
    return ctx.canOnStation(permission, c.stationId, c.networkId);
}

/**
 * Live updates (FR MON 005, E3.7): a Server-Sent Events stream of what changed, limited to what the user may see.
 * It carries ids only: the portal re-reads the changed charger, session or command through the normal endpoints.
 * The stream ends when the access token expires; the portal reconnects with a fresh one, which also picks up any change
 * to the user's roles.
 */
@ApiTags('Live updates')
@ApiBearerAuth()
@Controller('live')
export class LiveController {
    private readonly open = new Map<string, number>();

    constructor(private readonly hub: LiveHub, private readonly jwt: JwtService) {}

    @Get()
    @Authenticated()
    @ApiOperation({
        summary: 'Stream of changes (text/event-stream)',
        description:
            'Events: `ready` (once), `change` with {kind: charger | session | command | notification | ticket, evseId, stationId, networkId, id}, ' +
            '`resync` (changes may have been missed: re-read everything) and `expired` (the access token ran out: reconnect).',
    })
    @ApiOkResponse({ description: 'An event stream', content: { 'text/event-stream': {} } })
    stream(@Access() ctx: AccessContext, @Req() req: Request, @Res() res: Response): void {
        if (!ctx.has(P.EVSE_READ) && !ctx.has(P.SESSION_READ)) throw Errors.forbidden();
        const count = this.open.get(ctx.userId) ?? 0;
        if (count >= MAX_STREAMS_PER_USER) {
            throw new AppError(429, 'TOO_MANY_STREAMS', 'Too many live update streams are open for this account. Close some tabs.');
        }
        this.open.set(ctx.userId, count + 1);

        const token = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? '';
        const exp = (this.jwt.decode(token) as { exp?: number } | null)?.exp;
        const endsInMs = exp ? Math.max(1000, exp * 1000 - Date.now()) : 60_000;

        req.socket.setTimeout(0);
        req.socket.setNoDelay(true);
        res.status(200).set({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
            // nginx and similar proxies must pass events on at once
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();

        const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        send('ready', { listening: this.hub.listening });

        const unsubscribe = this.hub.subscribe((batch: LiveBatch) => {
            if ('resync' in batch) {
                send('resync', {});
                return;
            }
            for (const c of batch.changes) {
                if (maySee(ctx, c)) send('change', { kind: c.kind, evseId: c.evseId, stationId: c.stationId, networkId: c.networkId, id: c.id });
            }
        });
        const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
        const expire = setTimeout(() => {
            send('expired', {});
            res.end();
        }, endsInMs);

        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            unsubscribe();
            clearInterval(keepalive);
            clearTimeout(expire);
            const left = (this.open.get(ctx.userId) ?? 1) - 1;
            if (left > 0) this.open.set(ctx.userId, left);
            else this.open.delete(ctx.userId);
        };
        res.on('close', close);
        res.on('finish', close);
    }
}
