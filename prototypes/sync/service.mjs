// Standalone test process. The upstream CoreModule hardcodes a wildcard
// listener. Constrain it before starting the HTTP and WebSocket server.
import { Server } from 'node:net'
import { container } from '@powersync/lib-services-framework'
import * as core from '@powersync/service-core'
import { CoreModule } from '@powersync/service-module-core'
import { PostgresModule } from '@powersync/service-module-postgres'
import { PostgresStorageModule } from '@powersync/service-module-postgres-storage'

const listen = Server.prototype.listen
Server.prototype.listen = function (options, ...args) {
  if (!options?.port) throw Error('Unexpected listener')
  return listen.call(this, { ...options, host: '127.0.0.1' }, ...args)
}

const source = { type: 'postgresql', uri: process.env.SOURCE, sslmode: 'disable' }
const config = {
  port: 58080,
  telemetry: { disable_telemetry_sharing: true },
  replication: { connections: [source] },
  storage: { ...source, uri: new URL('/buckets', source.uri).href },
  client_auth: {
    jwks: { keys: [{ kty: 'oct', alg: 'HS256', kid: 'test', k: process.env.SIGNING_KEY }] },
    audience: ['habit']
  },
  sync_config: { content: `
config:
  edition: 3
streams:
  private_data:
    auto_subscribe: true
    queries:
      - SELECT * FROM records WHERE account_id = auth.user_id()
      - SELECT * FROM reviews WHERE account_id = auth.user_id()
` }
}

container.registerDefaults()
const modules = new core.modules.ModuleManager()
modules.register([new CoreModule(), new PostgresModule(), new PostgresStorageModule()])
container.register(core.ModuleManager, modules)
container.register(core.utils.CompoundConfigCollector, new core.utils.CompoundConfigCollector())
const serviceContext = new core.system.ServiceContextContainer({
  serviceMode: core.system.ServiceContextMode.UNIFIED,
  configuration: await core.utils.loadConfig({ config_base64: Buffer.from(JSON.stringify(config)).toString('base64') })
})
const replication = new core.replication.ReplicationEngine()
serviceContext.register(core.replication.ReplicationEngine, replication)
serviceContext.lifeCycleEngine.withLifecycle(replication, {
  start: engine => engine.start(), stop: engine => engine.shutDown()
})
await modules.initialize(serviceContext)
await core.migrations.ensureAutomaticMigrations({ serviceContext })
await serviceContext.lifeCycleEngine.start()
await container.probes.ready()
