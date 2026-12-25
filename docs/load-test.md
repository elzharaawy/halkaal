# Load test: public storefront routes (phase 7 slice 9)

Run: `pnpm --filter @tably/api load:test [seconds] [connections]` (`apps/api/scripts/load-test.ts`). It works on a
**local test database only**: it makes its own `tably_load` database (dropped and made again each run; it refuses a
database named in `.env`, the test and e2e databases, and any Postgres not on this machine), uses Redis database 10, builds the
API and starts it in production mode on port 4390, publishes the demo location's storefront, and then, per route, keeps
`connections` requests in flight back to back for `seconds` after a 2 s warm-up. Rate limits are off (one machine sends
everything); queues are off.

## Results (2026-12-23)

Machine: Windows 11, 16 CPU threads, Node 25.2.1, Postgres 18 and Redis in Docker Desktop on the same machine, the load
generator on the same machine too. Demo menu: 10 items in 4 categories; the quote has 4 lines. 50 connections, 15 s
per route.

| Route                                   | Requests | Errors | Req/s | p50      | p95      | p99      | Max      | API CPU | Postgres CPU | DB tx / request |
| --------------------------------------- | -------- | ------ | ----- | -------- | -------- | -------- | -------- | ------- | ------------ | --------------- |
| `GET /public/storefronts/:slug`         | 6686     | 0      | 443   | 110.1 ms | 133.4 ms | 143.6 ms | 158.5 ms | 103%    | 115%         | 1.88            |
| `GET /public/storefronts/:slug/menu`    | 3991     | 0      | 263   | 186.5 ms | 218.7 ms | 243.5 ms | 257.7 ms | 100%    | 114%         | 1.89            |
| `POST /public/storefronts/:slug/quotes` | 2052     | 0      | 134   | 365.4 ms | 434.2 ms | 471.1 ms | 500.4 ms | 101%    | 97%          | 1.95            |

CPU is a percentage of one core. Latency is high because 50 requests wait in line at all times; at low traffic each
answer takes a few milliseconds.

## The first bottleneck: the API's one thread, spent on per-query work

The API process sits at 100% of one core on every route while Postgres uses about one core of sixteen: the API is the
limit, and Postgres has plenty of room. A CPU profile of the menu route under load (inspector, after warm-up) puts
about a third of the API's time in Drizzle building queries (`is`, `buildQueryFromSourceParams`, `buildSelection`),
another quarter writing to the database sockets, and about a tenth in the `pg` driver; Fastify, Zod and the route's own
code are a few percent. The cause is the number of queries: **one menu answer runs 17 database statements and one
storefront answer 11** (two transactions each: the slug lookup through `public_storefront_by_slug()`, then the tenant
transaction with its `set_config`; the POS menu is loaded table by table). The quote does the storefront, the menu and
the pickup slots, so it costs about twice the menu.

What would raise it, in order of effect (none built; listed in `docs/launch-checklist.md`):

1. **A CDN in front of the API's public menu and storefront.** They are already `public, max-age=60`; a CDN would
   answer nearly all menu and storefront traffic. Quotes and checkout are `no-store` and always reach the API.
2. **A short in-process cache of the public menu and storefront per slug** (a few seconds), so concurrent guests share
   one load. It must drop an entry when the menu, an 86, the pause switch or the Relay's state changes.
3. **More API processes** (one per core, behind the load balancer): the work is CPU-bound and shares nothing in memory.
4. Fewer statements per menu load (one query with joins, or a per-business menu version to skip unchanged loads).

For scale: one venue's storefront at dinner might see a few requests per second, so a single API process covers many
venues before any of this is needed.
