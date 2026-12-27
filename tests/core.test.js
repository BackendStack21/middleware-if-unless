const { describe, it, before, after } = require('node:test')
const expect = require('chai').expect
const request = require('supertest')
const iffUnless = require('../index')()

const middleware = function (req, res, next) {
  res.body = 'hit'
  res.setHeader('id', req.params ? String(req.params.id) : '')

  return next()
}

describe('middleware-if-unless', () => {
  let server
  const service = require('restana')({
    defaultRoute: (req, res) => res.send(200)
  })

  it('should successfully setup the testing HTTP service', async () => {
    // extend middleware with iff-unless
    iffUnless(middleware)

    // setup execution rules
    service.use(middleware
      .iff(req => req.url.startsWith('/pets'))
      .iff([
        '/pets/*',
        '/pets/:id',
        {
          methods: ['GET'],
          url: '/pets/:id',
          version: '3.0.0',
          updateParams: true
        }
      ])
      .unless([
        '/pets/groups/list',
        {
          url: '/pets/:id', methods: ['DELETE']
        }
      ])
      .unless(req => req.url.endsWith('.js'))
      .unless([{
        url: '/pets/:id', methods: ['GET'], version: '2.x'
      }])
    )

    server = await service.start(~~process.env.PORT)
  })

  describe('iff', () => {
    it('should hit middleware using GET /pets/:id', async () => {
      await request(server)
        .get('/pets/0')
        .then((response) => {
          expect(response.text).to.equal('hit')
        })
    })

    it('should hit middleware using GET /pets/retrieve/dogs', async () => {
      await request(server)
        .get('/pets/retrieve/dogs')
        .then((response) => {
          expect(response.text).to.equal('hit')
        })
    })
  })

  describe('unless', () => {
    it('should skip middleware using DELETE /pets/0', async () => {
      await request(server)
        .del('/pets/0')
        .then((response) => {
          expect(response.text).to.equal('')
        })
    })

    it('should skip middleware using GET /pets/groups/list', async () => {
      await request(server)
        .get('/pets/groups/list')
        .then((response) => {
          expect(response.text).to.equal('')
        })
    })

    it('should skip middleware using GET *.js', async () => {
      await request(server)
        .get('/script.js')
        .then((response) => {
          expect(response.text).to.equal('')
        })
    })

    it('should skip middleware on GET /pets/:id using accept-version 2.x', async () => {
      await request(server)
        .get('/pets/0')
        .set('accept-version', '2.0.1')
        .then((response) => {
          expect(response.text).to.equal('')
        })
    })

    it('should hit middleware on GET /pets/:id using accept-version 3.x', async () => {
      await request(server)
        .get('/pets/0')
        .set('accept-version', '3.x')
        .then((response) => {
          expect(response.text).to.equal('hit')
        })
    })

    it('should get middleware route params on GET /pets/:id using accept-version 3.x', async () => {
      await request(server)
        .get('/pets/0')
        .set('accept-version', '3.x')
        .then((response) => {
          expect(response.headers.id).to.equal('0')
        })
    })
  })

  describe('router cache', () => {
    const iu = require('../index')
    const req = (url, method = 'GET', headers = {}) => ({ url, method, headers })
    const makeCounter = () => {
      const mw = (req, res, next) => {
        mw.hits += 1
        return next()
      }
      mw.hits = 0
      return mw
    }
    const check = (guarded, mw, r) => {
      mw.hits = 0
      guarded(r, {}, () => {})
      return mw.hits
    }

    it('should not reuse a cached router for arrays sharing length, first and last endpoints', () => {
      const factory = iu()
      const auth = makeCounter()

      // both arrays map to the same legacy cache key "3|/health|/status"
      factory(auth).unless(['/health', '/admin', '/status'])
      const guarded = factory(auth).unless(['/health', '/public', '/status'])

      // /admin is not excluded by the second array: middleware must run
      expect(check(guarded, auth, req('/admin'))).to.equal(1)

      // /public is excluded by the second array: middleware must be skipped
      expect(check(guarded, auth, req('/public'))).to.equal(0)
    })

    // GHSA-fj6c-fjxh-c45p: identity-keyed caches must not serve stale routes
    // when endpoint or routerOpts objects are reused and mutated.
    it('should not reuse stale normalized endpoints when an endpoint url is mutated', () => {
      const noop = (req, res, next) => next()

      // Mutated url across separate factories (unless)
      const ep = { url: '/admin', methods: ['GET'] }
      iu()(noop).unless([ep])
      ep.url = '/public'
      const auth1 = makeCounter()
      const guardedUnless = iu()(auth1).unless([ep])
      expect(check(guardedUnless, auth1, req('/admin'))).to.equal(1)
      expect(check(guardedUnless, auth1, req('/public'))).to.equal(0)

      // Mutated url through iff() and { endpoints } object form
      const epIff = { url: '/public', methods: ['GET'] }
      iu()(noop).iff({ endpoints: [epIff] })
      epIff.url = '/admin'
      const auth2 = makeCounter()
      const guardedIff = iu()(auth2).iff({ endpoints: [epIff] })
      expect(check(guardedIff, auth2, req('/admin'))).to.equal(1)
      expect(check(guardedIff, auth2, req('/public'))).to.equal(0)

      // Mutating an endpoint on a shared factory must not poison fresh objects
      const shared = iu()
      const epShared = { url: '/admin', methods: ['GET'] }
      shared(noop).unless([epShared])
      epShared.url = '/public'
      shared(noop).unless([epShared])
      const auth3 = makeCounter()
      const freshGuard = shared(auth3).unless([{ url: '/public', methods: ['GET'] }])
      expect(check(freshGuard, auth3, req('/admin'))).to.equal(1)
      expect(check(freshGuard, auth3, req('/public'))).to.equal(0)
    })

    it('should handle mutated endpoint methods, version, and updateParams', () => {
      const factory = iu()

      // Reassigned methods on a shared factory
      const epReassign = { url: '/resource', methods: ['GET'] }
      const auth1 = makeCounter()
      const guardBefore = factory(auth1).unless([epReassign])
      epReassign.methods = ['POST']
      const auth2 = makeCounter()
      const guardAfter = factory(auth2).unless([epReassign])
      expect(check(guardAfter, auth2, req('/resource', 'GET'))).to.equal(1)
      expect(check(guardAfter, auth2, req('/resource', 'POST'))).to.equal(0)
      expect(check(guardBefore, auth1, req('/resource', 'GET'))).to.equal(0)

      // In-place methods mutation (push and splice) without reassignment
      const epInPlace = { url: '/items', methods: ['POST'] }
      const auth3 = makeCounter()
      const guardInitial = factory(auth3).unless([epInPlace])
      epInPlace.methods.push('PUT')
      const auth4 = makeCounter()
      const guardPushed = factory(auth4).unless([epInPlace])
      expect(check(guardPushed, auth4, req('/items', 'GET'))).to.equal(1)
      expect(check(guardPushed, auth4, req('/items', 'POST'))).to.equal(0)
      expect(check(guardPushed, auth4, req('/items', 'PUT'))).to.equal(0)
      expect(check(guardInitial, auth3, req('/items', 'PUT'))).to.equal(1)

      epInPlace.methods.splice(0, 1)
      const auth5 = makeCounter()
      const guardSpliced = factory(auth5).unless([epInPlace])
      expect(check(guardSpliced, auth5, req('/items', 'POST'))).to.equal(1)
      expect(check(guardSpliced, auth5, req('/items', 'PUT'))).to.equal(0)

      // Mutated version on a shared factory
      const epVersion = { url: '/v', methods: ['GET'] }
      factory((req, res, next) => next()).unless([epVersion])
      epVersion.version = '2.x'
      const auth6 = makeCounter()
      const guardVersion = factory(auth6).unless([epVersion])
      expect(check(guardVersion, auth6, req('/v'))).to.equal(1)
      expect(check(guardVersion, auth6, req('/v', 'GET', { 'accept-version': '1.0.0' }))).to.equal(1)
      expect(check(guardVersion, auth6, req('/v', 'GET', { 'accept-version': '2.0.0' }))).to.equal(0)

      // Mutated updateParams both directions on a shared factory
      const epParams = { url: '/users/:id', methods: ['GET'], updateParams: false }
      factory((req, res, next) => next()).iff([epParams])
      epParams.updateParams = true
      const rTrue = req('/users/42')
      factory((req, res, next) => next()).iff([epParams])(rTrue, {}, () => {})
      expect(rTrue.params).to.deep.equal({ id: '42' })

      epParams.updateParams = false
      const rFalse = req('/users/42')
      factory((req, res, next) => next()).iff([epParams])(rFalse, {}, () => {})
      expect(rFalse.params).to.equal(undefined)
    })

    it('should not reuse stale cached routers when a shared routerOpts object is mutated', () => {
      const noop = (req, res, next) => next()
      const run = (factory, kind, endpoints, url) => {
        const auth = makeCounter()
        return check(factory(auth)[kind](endpoints), auth, req(url))
      }

      const opts = {
        caseSensitive: false,
        ignoreTrailingSlash: true,
        maxParamLength: 200,
        ignoreDuplicateSlashes: false
      }
      const iu1 = iu(opts)
      // Warm every endpoint on iu1 BEFORE mutating opts
      iu1(noop).unless(['/public'])
      iu1(noop).unless(['/items/:id'])
      iu1(noop).unless(['/'])

      opts.caseSensitive = true
      opts.ignoreTrailingSlash = false
      opts.maxParamLength = 5
      opts.ignoreDuplicateSlashes = true
      const iu2 = iu(opts)
      // Warm /other on iu2 BEFORE calling iu1 on /other
      iu2(noop).unless(['/other'])

      // iu2 must enforce the mutated options for both unless() and iff()
      expect(run(iu2, 'unless', ['/public'], '/PUBLIC')).to.equal(1)
      expect(run(iu2, 'unless', ['/public'], '/public/')).to.equal(1)
      expect(run(iu2, 'unless', ['/public'], '/public')).to.equal(0)
      expect(run(iu2, 'unless', ['/public'], '//public')).to.equal(0)
      expect(run(iu2, 'unless', ['/items/:id'], '/items/123456')).to.equal(1)
      expect(run(iu2, 'unless', ['/'], '//')).to.equal(0)
      expect(run(iu2, 'iff', ['/public'], '/PUBLIC')).to.equal(0)
      expect(run(iu2, 'iff', ['/public'], '/public/')).to.equal(0)

      // iu1 must keep the options snapshotted when it was created
      expect(run(iu1, 'unless', ['/other'], '/OTHER')).to.equal(0)
      expect(run(iu1, 'unless', ['/other'], '/other/')).to.equal(0)
      expect(run(iu1, 'unless', ['/public'], '//public')).to.equal(1)
      expect(run(iu1, 'unless', ['/items/:id'], '/items/123456')).to.equal(0)
      expect(run(iu1, 'unless', ['/'], '//')).to.equal(1)
      expect(run(iu1, 'iff', ['/other'], '/OTHER')).to.equal(1)
      expect(run(iu1, 'iff', ['/other'], '/other/')).to.equal(1)

      // Reverse ignoreDuplicateSlashes mutation (true -> false)
      opts.ignoreDuplicateSlashes = false
      const iu3 = iu(opts)
      expect(run(iu3, 'unless', ['/public'], '//public')).to.equal(1)
      expect(run(iu3, 'unless', ['/'], '//')).to.equal(1)

      // Non-boolean falsy caseSensitive and explicit null routerOpts
      expect(run(iu({ caseSensitive: 0 }), 'iff', ['/Secret'], '/Secret')).to.equal(1)
      expect(run(iu({ caseSensitive: 0 }), 'iff', ['/Secret'], '/secret')).to.equal(1)
      expect(run(iu(null), 'iff', ['/Secret'], '/secret')).to.equal(1)

      // Prototype-backed ignoreDuplicateSlashes must not skip ROOT_TWIN when find-my-way ignores it
      const protoOpts = Object.create({ ignoreDuplicateSlashes: true })
      expect(run(iu(protoOpts), 'iff', ['/'], '//')).to.equal(1)
    })

    it('should isolate nested routerOpts.constraints mutations across factories', () => {
      const makeStrategy = (header) => ({
        name: 'version',
        storage: () => {
          const map = new Map()
          return {
            get: (v) => map.get(v) || null,
            set: (v, store) => map.set(v, store)
          }
        },
        deriveConstraint: (r) => r.headers[header],
        mustMatchWhenDerived: true
      })

      const opts = { constraints: { version: makeStrategy('x-v1') } }
      const iu1 = iu(opts)

      // Mutate constraints map and strategy after iu1 was created
      opts.constraints.version = makeStrategy('x-v2')
      const iu2 = iu(opts)

      const auth1 = makeCounter()
      const guard1 = iu1(auth1).iff([{ url: '/a', version: '1' }])
      expect(check(guard1, auth1, req('/a', 'GET', { 'x-v1': '1' }))).to.equal(1)
      expect(check(guard1, auth1, req('/a', 'GET', { 'x-v2': '1' }))).to.equal(0)

      const auth2 = makeCounter()
      const guard2 = iu2(auth2).iff([{ url: '/a', version: '1' }])
      expect(check(guard2, auth2, req('/a', 'GET', { 'x-v1': '1' }))).to.equal(0)
      expect(check(guard2, auth2, req('/a', 'GET', { 'x-v2': '1' }))).to.equal(1)
    })

    it('should isolate router caches per factory and handle inherited, circular, and toJSON endpoints', () => {
      const findMyWay = require('find-my-way')
      const noop = (req, res, next) => next()

      // Same routerOpts with different routerFactory must not share cache entries
      const sharedOpts = {}
      let builds1 = 0
      let builds2 = 0
      const f1 = iu(sharedOpts, (opts) => {
        builds1 += 1
        return findMyWay(opts)
      })
      const f2 = iu(sharedOpts, (opts) => {
        builds2 += 1
        return findMyWay(opts)
      })
      f1(noop).unless(['/a'])
      f1(noop).unless([{ url: '/a', methods: 'GET' }]) // cache hit within same factory
      f2(noop).unless(['/a'])
      expect(builds1).to.equal(1)
      expect(builds2).to.equal(1)

      // Prototype-backed endpoint objects and prototype mutation must not collide
      const factory = iu()
      const proto = { url: '/admin', methods: ['GET'] }
      const ep1 = Object.create(proto)
      const ep2 = Object.create({ url: '/public', methods: ['GET'] })
      factory(noop).unless([ep1])
      const auth1 = makeCounter()
      const guardedInherited = factory(auth1).unless([ep2])
      expect(check(guardedInherited, auth1, req('/admin'))).to.equal(1)
      expect(check(guardedInherited, auth1, req('/public'))).to.equal(0)

      proto.url = '/other'
      const auth2 = makeCounter()
      const guardedMutatedProto = factory(auth2).unless([ep1])
      expect(check(guardedMutatedProto, auth2, req('/admin'))).to.equal(1)
      expect(check(guardedMutatedProto, auth2, req('/other'))).to.equal(0)

      // Genuinely circular endpoint (without toJSON) must not throw
      const circular = { url: '/secret', methods: ['GET'] }
      circular.self = circular
      const auth3 = makeCounter()
      const guardedCircular = factory(auth3).iff([circular])
      expect(check(guardedCircular, auth3, req('/secret'))).to.equal(1)
      expect(check(guardedCircular, auth3, req('/public'))).to.equal(0)

      // Custom toJSON() spoofing an already-cached endpoint must not collide
      factory(noop).iff([{ url: '/public', methods: ['GET'] }])
      const spoofed = {
        url: '/secret',
        methods: ['GET'],
        toJSON: () => ({ url: '/public', methods: ['GET'] })
      }
      const auth4 = makeCounter()
      const guardedSpoofed = factory(auth4).iff([spoofed])
      expect(check(guardedSpoofed, auth4, req('/secret'))).to.equal(1)
      expect(check(guardedSpoofed, auth4, req('/public'))).to.equal(0)
    })

    it('should bypass caching for non-string url, version, or methods without colliding', () => {
      const noop = (req, res, next) => next()
      let builds = 0
      const customFactory = () => {
        builds += 1
        const entries = []
        return {
          on: (methods, url, optsOrHandler, maybeHandler) => {
            const handler = maybeHandler || optsOrHandler
            const version = maybeHandler ? optsOrHandler.constraints.version : undefined
            entries.push({ methods, url, version, handler })
          },
          lookup: (r, res) => {
            for (const e of entries) {
              const urlOk = e.url instanceof RegExp ? e.url.test(r.url) : e.url === r.url
              const methodOk = e.methods.some((m) => m instanceof RegExp ? m.test(r.method) : m === r.method)
              const versionOk = e.version instanceof RegExp ? e.version.test(r.headers.v || '') : true
              if (urlOk && methodOk && versionOk) return e.handler(r, res, {})
            }
            return false
          }
        }
      }

      const customIu = iu({}, customFactory)

      // Distinct RegExp urls both serialize to "{}" in JSON.stringify
      customIu(noop).unless([{ url: /^\/admin/ }])
      const auth1 = makeCounter()
      const guardUrl = customIu(auth1).unless([{ url: /^\/public/ }])
      expect(check(guardUrl, auth1, req('/admin'))).to.equal(1)
      expect(check(guardUrl, auth1, req('/public'))).to.equal(0)

      // Distinct RegExp versions must not collide
      customIu(noop).iff([{ url: '/v', version: /^1/ }])
      const auth2 = makeCounter()
      const guardVersion = customIu(auth2).iff([{ url: '/v', version: /^2/ }])
      expect(check(guardVersion, auth2, req('/v', 'GET', { v: '1' }))).to.equal(0)
      expect(check(guardVersion, auth2, req('/v', 'GET', { v: '2' }))).to.equal(1)

      // Distinct RegExp methods must not collide
      customIu(noop).iff([{ url: '/m', methods: [/^GET$/] }])
      const auth3 = makeCounter()
      const guardMethod = customIu(auth3).iff([{ url: '/m', methods: [/^POST$/] }])
      expect(check(guardMethod, auth3, req('/m', 'GET'))).to.equal(0)
      expect(check(guardMethod, auth3, req('/m', 'POST'))).to.equal(1)

      expect(builds).to.equal(6)
    })

    it('should not collide in routes map when version and path contain spaces', () => {
      const auth = makeCounter()
      const guarded = iu()(auth).iff([
        { url: '/a /b', methods: ['GET'], version: '1.0.0' },
        { url: '/b', methods: ['GET'], version: '1.0.0 /a' }
      ])
      expect(check(guarded, auth, req('/b', 'GET', { 'accept-version': '1.0.0' }))).to.equal(1)
      expect(check(guarded, auth, req('/a%20/b', 'GET', { 'accept-version': '1.0.0' }))).to.equal(1)
    })

    it('should enforce updated endpoint config end-to-end on Express 5 (GHSA-fj6c-fjxh-c45p PoC)', async () => {
      const express = require('express')
      const ep = { url: '/admin', methods: ['GET'] }
      const noop = (req, res, next) => next()
      iu()(noop).unless([ep])
      ep.url = '/public'

      const app = express()
      const auth = (req, res) => res.status(401).end('AUTH REQUIRED')
      app.use(iu()(auth).unless([ep]))
      app.get('/admin', (req, res) => res.end('ADMIN DATA'))
      app.get('/public', (req, res) => res.end('PUBLIC'))

      const adminRes = await request(app).get('/admin')
      expect(adminRes.status).to.equal(401)
      expect(adminRes.text).to.equal('AUTH REQUIRED')

      const publicRes = await request(app).get('/public')
      expect(publicRes.status).to.equal(200)
      expect(publicRes.text).to.equal('PUBLIC')
    })
  })

  // GHSA-66vh-5784-8983: the guard's matcher must not be stricter than the host
  // router (Express 4/5, restana), or iff() guards are skipped on URLs the host
  // still routes to the protected handler.
  describe('route matching aligned with host routers', () => {
    const req = (url, method = 'GET') => ({ url, method, headers: {} })
    const counter = () => {
      const mw = (req, res, next) => {
        mw.hits += 1
        return next()
      }
      mw.hits = 0
      return mw
    }
    const hitsFor = (guarded, mw, url, method) => {
      mw.hits = 0
      guarded(req(url, method), {}, () => {})
      return mw.hits
    }
    const paramsFor = (endpoints, url) => {
      const request = req(url)
      require('../index')()((req, res, next) => next()).iff(endpoints)(request, {}, () => {})
      return request.params
    }

    it('should run iff() guards on letter-case variants of the listed URLs', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff([
        { methods: ['GET', 'POST'], url: '/secret' },
        '/users/:id',
        '/admin/*'
      ])

      expect(hitsFor(guarded, auth, '/secret')).to.equal(1)
      expect(hitsFor(guarded, auth, '/SECRET')).to.equal(1)
      expect(hitsFor(guarded, auth, '/SeCrEt', 'POST')).to.equal(1)
      expect(hitsFor(guarded, auth, '/USERS/1')).to.equal(1)
      expect(hitsFor(guarded, auth, '/ADMIN/x')).to.equal(1)
      expect(hitsFor(guarded, auth, '/other')).to.equal(0)
    })

    it('should run iff() guards on trailing-slash variants of the listed URLs', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff([
        { methods: ['GET', 'POST'], url: '/secret' },
        '/users/:id',
        '/listed/'
      ])

      expect(hitsFor(guarded, auth, '/secret/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/secret/', 'POST')).to.equal(1)
      expect(hitsFor(guarded, auth, '/secret/?x=1')).to.equal(1)
      expect(hitsFor(guarded, auth, '/SECRET/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/users/1/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/listed')).to.equal(1)
      expect(hitsFor(guarded, auth, '/secret//')).to.equal(0)
    })

    it('should keep guarding the base path of wildcard endpoints', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff(['/admin/*'])

      expect(hitsFor(guarded, auth, '/admin/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/admin/?a=1')).to.equal(1)
      expect(hitsFor(guarded, auth, '/admin/x/')).to.equal(1)
    })

    it('should treat HEAD as GET, as host routers do', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff([
        '/secret',
        { methods: ['GET'], url: '/explicit' },
        { methods: ['POST'], url: '/write-only' }
      ])

      expect(hitsFor(guarded, auth, '/secret', 'HEAD')).to.equal(1)
      expect(hitsFor(guarded, auth, '/explicit', 'HEAD')).to.equal(1)
      expect(hitsFor(guarded, auth, '/write-only', 'HEAD')).to.equal(0)
    })

    it('should accept a single method given as a string', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff([{ methods: 'POST', url: '/x' }])

      expect(hitsFor(guarded, auth, '/x', 'POST')).to.equal(1)
      expect(hitsFor(guarded, auth, '/x')).to.equal(0)
    })

    it('should apply the same matching semantics to unless()', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).unless(['/public'])

      expect(hitsFor(guarded, auth, '/public')).to.equal(0)
      expect(hitsFor(guarded, auth, '/PUBLIC')).to.equal(0)
      expect(hitsFor(guarded, auth, '/public/')).to.equal(0)
      expect(hitsFor(guarded, auth, '/public', 'HEAD')).to.equal(0)
      expect(hitsFor(guarded, auth, '/private')).to.equal(1)
      expect(hitsFor(guarded, auth, '/PRIVATE/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/public', 'POST')).to.equal(1)
    })

    it('should guard every path an optional parameter expands to', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff(['/a/:b?'])

      expect(hitsFor(guarded, auth, '/a')).to.equal(1)
      expect(hitsFor(guarded, auth, '/a/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/a/x')).to.equal(1)
      expect(hitsFor(guarded, auth, '/a/x/')).to.equal(1)
    })

    it('should not throw on endpoints that normalize to the same route', () => {
      const auth = counter()
      const iu = require('../index')()
      const configs = [
        ['/foo', '/foo/', '/FOO'],
        ['/users/:id', '/users/:userId/'],
        ['/a/', '/a/:b?'],
        ['/a/:b/', '/a/:b?'],
        ['/f/:name.png', '/f/:name.PNG'],
        ['/t/a::b', '/T/A::B/'],
        [{ methods: ['GET', 'HEAD'], url: '/bar' }],
        [
          { methods: ['GET'], url: '/v', version: '1.0.0' },
          { methods: ['GET'], url: '/V/', version: '1.0.0' },
          { methods: ['GET'], url: '/v' }
        ]
      ]
      configs.push([{ methods: ['GET'], url: '/*' }, { methods: ['HEAD'], url: '*' }])
      for (const endpoints of configs) {
        expect(() => iu(auth).iff(endpoints), JSON.stringify(endpoints)).to.not.throw()
      }

      expect(hitsFor(iu(auth).iff(['/a/:b/', '/a/:b?']), auth, '/a')).to.equal(1)
      expect(hitsFor(iu(auth).iff(['/t/a::b', '/T/A::B/']), auth, '/t/A:B/')).to.equal(1)
      expect(hitsFor(iu(auth).iff([{ methods: ['GET', 'HEAD'], url: '/bar' }]), auth, '/bar', 'HEAD')).to.equal(1)
    })

    it('should still reject regex params that conflict on the same route', () => {
      expect(() => require('../index')()(counter()).iff([
        '/r/:id(^\\d+$)',
        '/r/:id(^[a-z]+$)'
      ])).to.throw(/already declared/)
    })

    it('should set req.params when any equivalent endpoint asks for it', () => {
      const endpoints = ['/users/:id', { url: '/users/:id/', updateParams: true }]

      expect(paramsFor(endpoints, '/users/1/')).to.deep.equal({ id: '1' })
      expect(paramsFor(endpoints, '/users/1')).to.deep.equal({ id: '1' })
    })

    it('should keep the param names of the endpoint that asks for params', () => {
      const endpoints = ['/users/:id', { url: '/users/:userId/', updateParams: true }]

      expect(paramsFor(endpoints, '/users/1/')).to.deep.equal({ userId: '1' })
    })

    it('should match the text after a param regardless of letter case', () => {
      const auth = counter()
      const iu = require('../index')()
      const pair = iu(auth).iff(['/a/:b.png', '/a/:b.PNG'])
      const pdf = iu(auth).iff(['/files/:name.pdf', '/range/:from-:to'])

      expect(hitsFor(pair, auth, '/a/x.png')).to.equal(1)
      expect(hitsFor(pair, auth, '/a/x.PNG')).to.equal(1)
      expect(hitsFor(pdf, auth, '/files/report.PDF')).to.equal(1)
      expect(hitsFor(pdf, auth, '/FILES/report.Pdf/')).to.equal(1)
      expect(hitsFor(pdf, auth, '/files/report.txt')).to.equal(0)
      expect(hitsFor(iu(auth).unless(['/files/:name.pdf']), auth, '/files/report.PDF')).to.equal(0)
    })

    it('should not set req.params from a case-insensitive comparison of the text after a param', () => {
      const endpoints = [{ url: '/docs/:id.json', updateParams: true }]

      // the host serves 'AbC': a lowercased value would differ from it
      expect(paramsFor(endpoints, '/docs/AbC.JSON')).to.equal(undefined)
      expect(paramsFor(endpoints, '/docs/AbC.json')).to.deep.equal({ id: 'AbC' })
    })

    it('should not let generated trailing-slash variants break registration', () => {
      const findMyWay = require('find-my-way')
      const trimming = (opts) => findMyWay({ ...opts, ignoreTrailingSlash: true })
      const auth = counter()
      let guarded
      expect(() => { guarded = require('../index')({}, trimming)(auth).iff(['/secret', '/admin/*']) }).to.not.throw()
      expect(hitsFor(guarded, auth, '/secret/')).to.equal(1)

      const iu = require('../index')()
      expect(() => iu(auth).iff(['/a(b)', '/A(B)'])).to.not.throw()
      expect(hitsFor(iu(auth).iff(['/a(b)', '/A(B)']), auth, '/A(b)')).to.equal(1)
      // find-my-way cannot hold both regex params on '/a/:b/': report it
      // rather than leave '/a/b/' unguarded
      expect(() => iu(auth).iff(['/a/:b(^\\d+$)/', '/a/:b(^[a-z]+$)'])).to.throw(/already declared/)
    })

    it('should keep route param values in their original letter case', () => {
      expect(paramsFor([{ url: '/users/:id', updateParams: true }], '/USERS/AbC')).to.deep.equal({ id: 'AbC' })
    })

    it('should match the root endpoint exactly', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff(['/'])

      expect(hitsFor(guarded, auth, '/')).to.equal(1)
      expect(hitsFor(guarded, auth, '//')).to.equal(1)
      expect(hitsFor(guarded, auth, '/x')).to.equal(0)

      // '//' is '/' for Express 5 but reaches a '/*' route on Express 4 and restana
      const open = counter()
      expect(hitsFor(require('../index')()(open).unless(['/']), open, '//')).to.equal(1)
      expect(hitsFor(require('../index')()(open).unless(['/']), open, '/')).to.equal(0)
    })

    it('should allow opting back into strict matching via router options', () => {
      const auth = counter()
      const guarded = require('../index')({
        caseSensitive: true,
        ignoreTrailingSlash: false
      })(auth).iff(['/secret'])

      expect(hitsFor(guarded, auth, '/secret')).to.equal(1)
      expect(hitsFor(guarded, auth, '/SECRET')).to.equal(0)
      expect(hitsFor(guarded, auth, '/secret/')).to.equal(0)
      expect(hitsFor(guarded, auth, '/secret', 'HEAD')).to.equal(1)
    })

    it('should support find-my-way ignoreDuplicateSlashes', () => {
      const auth = counter()
      const iu = require('../index')({ ignoreDuplicateSlashes: true })
      let root
      expect(() => { root = iu(auth).iff(['/']) }).to.not.throw()
      expect(() => iu(auth).iff(['/:x?'])).to.not.throw()
      expect(hitsFor(root, auth, '/')).to.equal(1)
      expect(hitsFor(root, auth, '//')).to.equal(1)
    })

    it('should keep the defaults when router options are explicitly undefined', () => {
      const auth = counter()
      const guarded = require('../index')({
        caseSensitive: undefined,
        ignoreTrailingSlash: undefined
      })(auth).iff(['/secret'])

      expect(hitsFor(guarded, auth, '/SECRET')).to.equal(1)
      expect(hitsFor(guarded, auth, '/secret/')).to.equal(1)
    })

    it('should support custom router factories', () => {
      const findMyWay = require('find-my-way')
      let receivedOpts
      const registered = []
      const customFactory = (opts) => {
        receivedOpts = opts
        const router = findMyWay(opts)
        return {
          on: (methods, url, ...rest) => {
            registered.push([methods, url])
            return router.on(methods, url, ...rest)
          },
          lookup: (req, res) => router.lookup(req, res)
        }
      }
      const auth = counter()
      const guarded = require('../index')({}, customFactory)(auth).iff(['/secret'])

      expect(receivedOpts).to.include({ caseSensitive: false, ignoreTrailingSlash: false })
      expect(registered).to.deep.equal([[['GET', 'HEAD'], '/secret'], [['GET', 'HEAD'], '/secret/']])
      expect(hitsFor(guarded, auth, '/SECRET/', 'HEAD')).to.equal(1)
    })

    // Hosts route on the raw path (no percent-decoding, '#' kept by restana),
    // find-my-way decodes first: a request is read both ways. iff() runs if
    // either reading matches, unless() skips only if both readings match.
    describe('requests read differently by the guard and the host', () => {
      const runs = (kind, endpoints, url, opts) => {
        const auth = counter()
        return hitsFor(require('../index')(opts)(auth)[kind](endpoints), auth, url)
      }
      const secret = ['/users/:id/secret']

      it('should run the middleware for both iff() and unless() when the route cannot be read', () => {
        for (const url of [
          '/users/' + 'a'.repeat(8193) + '/secret', // longer than maxParamLength
          'ftp://h/users/1/secret', // absolute-form
          'http://h/users/1/secret',
          '*', // asterisk-form
          // Express parses targets holding '#', whitespace, NBSP or BOM with
          // url.parse(), which turns '\\' into '/' and drops '//user@host'
          '/users\\1\\secret#x',
          '//x@y/users/1/secret#',
          '/users/1/secret?#',
          '/users/1/secret\t',
          '/users/1/secret\u00a0',
          '/users/1/secret\ufeff'
        ]) {
          expect(runs('iff', secret, url), url).to.equal(1)
          expect(runs('unless', secret, url), url).to.equal(1)
        }
        const short = { maxParamLength: 100 }
        expect(runs('iff', secret, '/users/' + 'a'.repeat(101) + '/secret', short)).to.equal(1)
        expect(runs('unless', secret, '/users/' + 'a'.repeat(101) + '/secret', short)).to.equal(1)
      })

      it('should run iff() guards when the raw path matches a listed route', () => {
        for (const url of [
          '/users/%zz/secret', // malformed percent-encoding
          '/users/1#/secret', // restana keeps '#' in the path
          '/users/%C4%B0/secret', // U+0130 breaks find-my-way's lowercasing
          '/users/%c4%b0/secret',
          '/users/İ/secret'
        ]) {
          expect(runs('iff', secret, url), url).to.equal(1)
          expect(runs('unless', secret, url), url).to.equal(1)
        }
        for (const url of ['/files/a%0Ab.pdf', '/files/a%0Db.pdf', '/files/a%E2%80%A8b.pdf', '/files/a%E2%80%A9b.pdf']) {
          expect(runs('iff', ['/files/:name.pdf'], url), url).to.equal(1)
          expect(runs('unless', ['/files/:name.pdf'], url), url).to.equal(1)
        }
      })

      it('should run unless() middleware when only the decoded path matches', () => {
        expect(runs('unless', ['/public'], '/%70ublic')).to.equal(1)
        expect(runs('unless', ['/public'], '/public#x')).to.equal(1)
        expect(runs('unless', ['/tasks'], '/tas%E2%84%AAs')).to.equal(1) // Kelvin sign
        expect(runs('unless', ['/tasks'], '/tasKs')).to.equal(1)
        expect(runs('unless', ['/users/1/secret'], '/users/1/%73ecret')).to.equal(1)
      })

      it('should run the middleware for empty params, which hosts read differently', () => {
        expect(runs('unless', ['/users/:id'], '/users/')).to.equal(1)
        expect(runs('unless', ['/users/:id'], '/USERS/')).to.equal(1)
        expect(runs('unless', ['/a/:b?'], '/a//')).to.equal(1)
        expect(runs('iff', ['/users/:id'], '/users/')).to.equal(1)
        // restana reads '-2' as a single param of '/r/:from-:to'
        expect(runs('iff', ['/r/:from-:to'], '/r/-2')).to.equal(1)
        expect(runs('iff', ['/r/:from-:to'], '/R/1-/')).to.equal(1)
        // Express 5 routes '/docs/' elsewhere ('/docs/*splat' needs a character)
        expect(runs('unless', ['/docs/*'], '/docs/')).to.equal(1)
        expect(runs('iff', ['/docs/*'], '/docs/')).to.equal(1)
        expect(runs('unless', ['/:page'], '/')).to.equal(1)
      })

      it('should not fail closed on long percent-encoded param values', () => {
        for (const url of ['/blog/' + '%D0%BF'.repeat(17), '/blog/' + '%E5%85%B3'.repeat(12), '/blog/' + 'a%20'.repeat(26)]) {
          expect(runs('unless', ['/blog/:slug'], url), url).to.equal(0)
        }
        expect(runs('iff', ['/:tenant/admin'], '/' + '%D0%BF'.repeat(17))).to.equal(0)
      })

      it('should match endpoints with characters that travel percent-encoded', () => {
        const endpoints = ['/über-uns', '/关于/:id', '/my page']
        for (const url of ['/%C3%BCber-uns', '/%c3%bcber-uns/', '/%E5%85%B3%E4%BA%8E/1', '/my%20page']) {
          expect(runs('unless', endpoints, url), url).to.equal(0)
          expect(runs('iff', endpoints, url), url).to.equal(1)
        }
        expect(runs('unless', endpoints, '/%C3%BCber-uns2')).to.equal(1)

        // written percent-encoded, as Express routes must be
        const encoded = ['/%C3%BCber-uns', '/a%2Fb']
        expect(runs('unless', encoded, '/%C3%BCber-uns')).to.equal(0)
        expect(runs('unless', encoded, '/%c3%bcber-uns/')).to.equal(0)
        expect(runs('unless', encoded, '/a/b')).to.equal(1)
        // find-my-way keeps reserved characters such as '%2F' encoded: an
        // endpoint holding one is guarded (iff) but never exempted (unless)
        expect(runs('iff', encoded, '/a%2Fb')).to.equal(1)
        expect(runs('unless', encoded, '/a%2Fb')).to.equal(1)

        // printable ASCII also travels raw, and hosts route '/~joe/x'
        // elsewhere: such endpoints match only as written, so they are
        // guarded (iff) but, as before, never exempted (unless)
        const ascii = ['/%7Ejoe/*', '/a%7Bb%7D', '/v1%2E0/status']
        for (const url of ['/~joe/x', '/a{b}', '/v1.0/status', '/%7Ejoe/x', '/v1%2E0/status']) {
          expect(runs('unless', ascii, url), url).to.equal(1)
        }
        for (const url of ['/%7Ejoe/x', '/%7ejoe/x', '/a%7Bb%7D', '/v1%2E0/status']) {
          expect(runs('iff', ascii, url), url).to.equal(1)
        }
        for (const url of ['/~joe/x', '/a{b}', '/v1.0/status']) {
          expect(runs('iff', ascii, url), url).to.equal(0)
        }
        expect(runs('iff', encoded, '/%C3%BCber-uns')).to.equal(1)
      })

      it('should not run the middleware for unrelated requests', () => {
        for (const url of [
          '/blog/%C4%B0stanbul',
          '/assets/My%20File%5F1.png',
          '/blog/%zz',
          '/blog/tas%E2%84%AAs'
        ]) {
          expect(runs('iff', ['/admin/*'], url), url).to.equal(0)
        }
        expect(runs('unless', ['/internal/*'], '/internal/%31')).to.equal(0)
        expect(runs('iff', ['/public/*'], '/private/%31')).to.equal(0)
      })

      it('should not treat ordinary encoded values or query strings as ambiguous', () => {
        const auth = counter()
        const guarded = require('../index')()(auth).unless(['/files/:name', '/search'])

        expect(hitsFor(guarded, auth, '/files/my%20doc')).to.equal(0)
        expect(hitsFor(guarded, auth, '/files/caf%C3%A9')).to.equal(0)
        expect(hitsFor(guarded, auth, '/files/a%2Fb')).to.equal(0)
        expect(hitsFor(guarded, auth, '/files/b%6Fb')).to.equal(0)
        expect(hitsFor(guarded, auth, '/search?q=%C4%B0stanbul')).to.equal(0)
        expect(hitsFor(guarded, auth, '/search?q=%70')).to.equal(0)
      })

      it('should set decoded req.params', () => {
        expect(paramsFor([{ url: '/users/:id/secret', updateParams: true }], '/users/b%6Fb/secret')).to.deep.equal({ id: 'bob' })
      })

      it('should not treat U+0130 as ambiguous when matching is case-sensitive', () => {
        expect(runs('unless', ['/users/:id'], '/users/%C4%B0', { caseSensitive: true })).to.equal(0)
      })
    })

    describe('guards mounted under a prefix', () => {
      const express = require('express')
      const deny = () => require('../index')()((req, res) => res.status(401).end('DENIED'))
      const handler = (req, res) => res.end('SECRET')
      const full = [{ url: '/api/secret', methods: ['GET', 'POST'] }]
      const relative = [{ url: '/secret', methods: ['GET', 'POST'] }]
      const statuses = async (app, paths = ['/api/secret', '/api/SECRET', '/api/secret/', '/api/secret?x=1']) => {
        const out = []
        for (const path of paths) {
          out.push((await request(app).get(path)).status, (await request(app).post(path)).status)
        }
        return [...new Set(out)]
      }
      const routerApp = (guard) => {
        const app = express()
        const router = express.Router()
        router.use(guard)
        router.all('/secret', handler)
        app.use('/api', router)
        return app
      }

      it('should run iff() guards with full-path endpoints inside a mounted Router', async () => {
        expect(await statuses(routerApp(deny().iff(full)))).to.deep.equal([401])
      })

      it('should run iff() guards with full-path endpoints mounted with app.use(prefix, guard)', async () => {
        const app = express()
        app.use('/api', deny().iff(full))
        app.all('/api/secret', handler)
        expect(await statuses(app)).to.deep.equal([401])
      })

      it('should run iff() guards in nested Routers and at the mount root', async () => {
        const app = express()
        const outer = express.Router()
        const inner = express.Router()
        inner.use(deny().iff(['/api/v1/secret', '/api/v1']))
        inner.get('/secret', handler)
        inner.get('/', handler)
        outer.use('/v1', inner)
        app.use('/api', outer)
        for (const path of ['/api/v1/secret', '/api/v1', '/api/v1/']) {
          expect((await request(app).get(path)).status, path).to.equal(401)
        }
      })

      it('should run iff() guards on full paths mounted on connect-style hosts without req.baseUrl', async () => {
        // restana strips the prefix (and sets only req.originalUrl) in nested routers
        const app = require('restana')()
        const router = app.newRouter()
        router.use(require('../index')()((req, res) => {
          res.statusCode = 401
          res.end('DENIED')
        }).iff(['/api/secret']))
        router.get('/secret', handler)
        app.use('/api', router)
        const server = await app.start(0, '127.0.0.1')
        try {
          for (const path of ['/api/secret', '/api/SECRET', '/api/secret/']) {
            expect((await request(server).get(path)).status, path).to.equal(401)
          }
        } finally {
          await app.close()
        }
      })

      it('should keep relative endpoints working inside a mounted Router', async () => {
        expect(await statuses(routerApp(deny().iff(relative)))).to.deep.equal([401])
        expect(await statuses(routerApp(deny().unless(relative)))).to.deep.equal([200])
      })

      it('should read unless() endpoints relative to the mount point only', async () => {
        expect(await statuses(routerApp(deny().unless(full)))).to.deep.equal([401])
      })

      it('should not run iff() guards for other routes under the mount', async () => {
        const app = routerApp(deny().iff(full))
        const router = express.Router()
        router.use(deny().iff(full))
        router.get('/public', handler)
        app.use('/api', router)
        expect((await request(app).get('/api/public')).status).to.equal(200)
      })

      it('should run iff() guards for full-path endpoints starting with a param', async () => {
        const app = express()
        const router = express.Router({ mergeParams: true })
        router.use(deny().iff(['/:tenant/secret']))
        router.get('/secret', handler)
        app.use('/:tenant', router)
        expect((await request(app).get('/acme/secret')).status).to.equal(401)
        expect((await request(app).get('/acme/public')).status).to.equal(404)
      })

      it('should run iff() guards for param-led endpoints matching the full path (fail closed)', async () => {
        const app = express()
        const router = express.Router()
        router.use(deny().iff(['/:section/:id']))
        router.get('/users', handler)
        router.get('/other/path/deep', handler)
        app.use('/api', router)
        expect((await request(app).get('/api/users')).status).to.equal(401)
        expect((await request(app).get('/api/other/path/deep')).status).to.equal(200)
      })

      it('should set req.params from full-path endpoints', () => {
        const request = { method: 'GET', headers: {}, url: '/users/AbC', baseUrl: '/api', originalUrl: '/api/users/AbC' }
        require('../index')()((req, res, next) => next()).iff([{ url: '/api/users/:id', updateParams: true }])(request, {}, () => {})
        expect(request.params).to.deep.equal({ id: 'AbC' })
      })

      it('should fail closed on unreadable full-path readings', () => {
        const auth = counter()
        const guarded = require('../index')()(auth).iff(['/api/secret'])
        auth.hits = 0
        guarded({ method: 'GET', headers: {}, url: '/x', originalUrl: 'http://host/api/x' }, {}, () => {})
        expect(auth.hits).to.equal(1)
      })
    })

    // End to end on real hosts: raw request targets (supertest would normalize them)
    const hostSuite = (name, createApp) => describe(`${name} host`, () => {
      const net = require('net')
      const servers = {}
      const send = (kind, target) => new Promise((resolve, reject) => {
        const socket = net.connect(servers[kind].port, '127.0.0.1', () => {
          socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
        })
        let data = ''
        socket.on('data', (chunk) => { data += chunk })
        socket.on('error', reject)
        socket.on('end', () => resolve(data.split('\r\n\r\n').slice(1).join('').trim()))
      })

      before(async () => {
        const iu = require('../index')()
        const deny = () => iu((req, res) => {
          res.statusCode = 401
          res.end('DENIED')
        })
        servers.iff = await createApp(
          deny().iff(['/', '/secret', '/users/:id/secret', '/files/:name.pdf', '/admin/*']),
          ['/', '/secret', '/users/:id/secret', '/files/:name.pdf', '/admin/*', '/:page']
        )
        servers.unless = await createApp(
          deny().unless(['/public', '/tasks', '/docs/*', '/über-uns', '/blog/:slug']),
          ['/public', '/tasks', '/docs/*', '/%C3%BCber-uns', '/blog/:slug', '/:page']
        )
      })

      after(async () => {
        for (const server of Object.values(servers)) await server.close()
      })

      it('should run iff() guards for every target routed to a guarded handler', async () => {
        for (const target of [
          '/', '//', '/secret', '/SECRET', '/secret/', '/users/1/SECRET/', '/users/%zz/secret', '/users/1#/secret',
          '/users/%C4%B0/secret', '/files/report.PDF', '/files/a%0Ab.pdf', '/users/' + 'a'.repeat(101) + '/secret',
          '/admin/x', '/ADMIN/x', '/admin\\users#', '/users\\1\\secret#x', '//x@y/secret#'
        ]) {
          expect(await send('iff', target), target).to.equal('DENIED')
        }
        expect(await send('iff', '/%C4%B0stanbul')).to.equal('/:page')
        expect(await send('iff', '/My%20File%5F1')).to.equal('/:page')
      })

      it('should only skip unless() middleware for the listed routes', async () => {
        for (const target of ['/%70ublic', '/public#x', '/tas%E2%84%AAs', '/private', '/docs/']) {
          expect(await send('unless', target), target).to.equal('DENIED')
        }
        for (const [target, route] of [
          ['/public', '/public'], ['/PUBLIC/', '/public'], ['/public?q=%C4%B0stanbul', '/public'], ['/tasks', '/tasks'],
          ['/docs/x', '/docs/*'], ['/%C3%BCber-uns', '/%C3%BCber-uns'], ['/blog/' + '%D0%BF'.repeat(17), '/blog/:slug']
        ]) {
          expect(await send('unless', target), target).to.equal(route)
        }
      })
    })

    hostSuite('restana', async (guard, routes) => {
      const app = require('restana')()
      app.use(guard)
      for (const route of routes) {
        app.get(route, (req, res) => res.send(route))
      }
      const server = await app.start(0, '127.0.0.1')
      return { port: server.address().port, close: () => app.close() }
    })

    hostSuite('express', async (guard, routes) => {
      const app = require('express')()
      app.use(guard)
      for (const route of routes) {
        app.get(route.replace(/\*$/, '*splat'), (req, res) => res.send(route))
      }
      const server = require('http').createServer(app)
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) }
    })
  })

  it('should successfully terminate the service', async () => {
    await service.close()
  })
})
