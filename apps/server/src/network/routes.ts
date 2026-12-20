import type { FastifyInstance } from 'fastify';
import { object } from '../http.js';
import type { Sources } from '../sources/service.js';

export function registerNetworkRoutes(app: FastifyInstance, sources: Sources) {
  app.get('/api/network', async () => sources.network());
  app.patch('/api/network', { schema: { body: object({ defaultProxy: { type: 'string', maxLength: 2048 }, byedpiEnabled: { type: 'boolean' }, revision: { type: 'integer', minimum: 0 } }, ['defaultProxy','revision']) } }, async req => { const body = req.body as { defaultProxy: string; revision: number; byedpiEnabled?: boolean }; return sources.configureNetwork(body.defaultProxy,body.revision,body.byedpiEnabled); });
  app.post('/api/network/test', { schema: { body: object({ defaultProxy: { type: 'string', maxLength: 2048 }, byedpiEnabled: { type: 'boolean' } }, ['defaultProxy']) } }, async req => { const b = req.body as { defaultProxy: string; byedpiEnabled?: boolean }; return sources.testNetwork(b.defaultProxy, b.byedpiEnabled); });
}
