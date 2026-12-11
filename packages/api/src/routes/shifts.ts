import { Hono } from 'hono';
import { z } from 'zod';
import { localDateSchema, shiftCreateSchema, shiftUpdateSchema, yearMonthSchema } from '@albapay/shared';
import type { AppDeps } from '../deps';
import { parse, readJson } from '../http/validate';
import { createShift, deleteShift, updateShift } from '../shifts';

const shiftParams = z.object({ workDate: localDateSchema, id: z.string().min(1).max(64) });

export function shiftRoutes(deps: AppDeps): Hono {
  const app = new Hono();

  app.get('/shifts', async (c) => {
    const { month } = parse(z.object({ month: yearMonthSchema }), c.req.query());
    return c.json({ shifts: await deps.store.listShiftsByMonth(month) });
  });

  app.post('/shifts', async (c) => {
    const input = parse(shiftCreateSchema, await readJson(c));
    return c.json(await createShift(deps, input), 201);
  });

  app.put('/shifts/:workDate/:id', async (c) => {
    const params = parse(shiftParams, c.req.param());
    const input = parse(shiftUpdateSchema, await readJson(c));
    return c.json(await updateShift(deps, params, input));
  });

  app.delete('/shifts/:workDate/:id', async (c) => {
    const params = parse(shiftParams, c.req.param());
    const { version } = parse(z.object({ version: z.coerce.number().int().min(1) }), c.req.query());
    const cancelled = await deleteShift(deps, params, version);
    return cancelled ? c.json(cancelled) : c.body(null, 204);
  });

  return app;
}
