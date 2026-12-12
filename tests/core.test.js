/* global describe, it */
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
    it('should not reuse a cached router for arrays sharing length, first and last endpoints', () => {
      const factory = require('../index')()
      let hits = 0
      const auth = (req, res, next) => {
        hits += 1
        return next()
      }
      const req = (url) => ({ url, method: 'GET', headers: {} })

      // both arrays map to the same legacy cache key "3|/health|/status"
      factory(auth).unless(['/health', '/admin', '/status'])
      const guarded = factory(auth).unless(['/health', '/public', '/status'])

      // /admin is not excluded by the second array: middleware must run
      guarded(req('/admin'), {}, () => {})
      expect(hits).to.equal(1)

      // /public is excluded by the second array: middleware must be skipped
      hits = 0
      guarded(req('/public'), {}, () => {})
      expect(hits).to.equal(0)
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

    it('should keep route param values in their original letter case', () => {
      expect(paramsFor([{ url: '/users/:id', updateParams: true }], '/USERS/AbC')).to.deep.equal({ id: 'AbC' })
    })

    it('should match the root endpoint exactly', () => {
      const auth = counter()
      const guarded = require('../index')()(auth).iff(['/'])

      expect(hitsFor(guarded, auth, '/')).to.equal(1)
      expect(hitsFor(guarded, auth, '/x')).to.equal(0)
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

    describe('requests the guard cannot match reliably run the middleware', () => {
      const ambiguous = [
        ['a param longer than maxParamLength', '/users/' + 'a'.repeat(101) + '/secret'],
        ['malformed percent-encoding', '/users/%zz/secret'],
        ['an absolute-form request target', 'ftp://h/users/1/secret'],
        ['an http absolute-form request target', 'http://h/users/1/secret'],
        ['an asterisk-form request target', '*'],
        ['a raw "#"', '/users/1#/secret'],
        ['a percent-encoded unreserved character', '/users/1/%73ecret'],
        ['a dotted capital I (U+0130) encoded', '/users/%C4%B0/secret'],
        ['a dotted capital I (U+0130) encoded in lowercase hex', '/users/%c4%b0/secret'],
        ['a dotted capital I (U+0130) as a raw character', '/users/İ/secret']
      ]

      for (const [label, url] of ambiguous) {
        it(`iff() and unless() with ${label}`, () => {
          const auth = counter()
          const iu = require('../index')()
          const endpoints = ['/users/:id/secret']

          expect(hitsFor(iu(auth).iff(endpoints), auth, url)).to.equal(1)
          expect(hitsFor(iu(auth).unless(endpoints), auth, url)).to.equal(1)
        })
      }

      it('should run unless() middleware for percent-encoded static segments', () => {
        const auth = counter()
        const guarded = require('../index')()(auth).unless(['/public'])

        expect(hitsFor(guarded, auth, '/%70ublic')).to.equal(1)
        expect(hitsFor(guarded, auth, '/public#x')).to.equal(1)
      })

      it('should not treat ordinary encoded values or query strings as ambiguous', () => {
        const auth = counter()
        const guarded = require('../index')()(auth).unless(['/files/:name', '/search'])

        expect(hitsFor(guarded, auth, '/files/my%20doc')).to.equal(0)
        expect(hitsFor(guarded, auth, '/files/caf%C3%A9')).to.equal(0)
        expect(hitsFor(guarded, auth, '/files/a%2Fb')).to.equal(0)
        expect(hitsFor(guarded, auth, '/search?q=%C4%B0stanbul')).to.equal(0)
        expect(hitsFor(guarded, auth, '/search?q=%70')).to.equal(0)
      })

      it('should not treat U+0130 as ambiguous when matching is case-sensitive', () => {
        const auth = counter()
        const guarded = require('../index')({ caseSensitive: true })(auth).unless(['/users/:id'])

        expect(hitsFor(guarded, auth, '/users/%C4%B0')).to.equal(0)
      })
    })
  })

  it('should successfully terminate the service', async () => {
    await service.close()
  })
})
