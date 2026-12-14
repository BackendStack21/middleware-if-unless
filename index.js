// PERF: Pre-created handler functions to reduce closure overhead
// These are reused across all route registrations
const updateParamsHandler = (req, res, params) => {
  if (hasEmptyParam(params)) return FAIL_CLOSED
  req.params = params
  return true
}
const noParamsHandler = (req, res, params) => hasEmptyParam(params) ? FAIL_CLOSED : true
const defaultHandler = () => false

// SECURITY: endpoints must match every request that connect-style host
// routers (Express 4/5, restana) send to the same handler: those routers are
// case-insensitive, accept one trailing slash and answer HEAD with the GET
// handler. A stricter matcher lets e.g. GET /SECRET, GET /secret/ or
// HEAD /secret reach a handler while an iff() guard for /secret is skipped.
// FAIL_CLOSED marks requests whose route cannot be read reliably: the
// middleware then runs for iff() and unless() alike.
const FAIL_CLOSED = Symbol('middleware-if-unless.fail-closed')
const BAD_URL = Symbol('middleware-if-unless.bad-url')
const failClosedHandler = () => FAIL_CLOSED
const badUrlHandler = () => BAD_URL

// find-my-way matches empty params ('/users/' for '/users/:id', '/docs/'
// for '/docs/*'); host routers disagree: Express 4 matches an empty
// wildcard but never an empty named param, Express 5 neither, restana both
// for a segment such as '/r/:from-:to' (it reads '-2' as one param).
const hasEmptyParam = (params) => {
  for (const name in params) {
    if (params[name] === '') return true
  }
  return false
}

// Host routers have no limit on param length. find-my-way's default (100)
// would fail closed on ordinary long values, all the more in the raw
// reading where each percent-encoded byte takes 5 characters ('%25XX').
const DEFAULT_MAX_PARAM_LENGTH = 8192

// Same pattern find-my-way uses to expand an optional last parameter
const OPTIONAL_PARAM_REGEXP = /(\/:[^/()]*?)\?(\/?)/

// '/a/:b?' -> ['/a/:b', '/a']: expanded here so that each resulting path can
// be deduplicated and given its trailing-slash twin before registration
function expandOptionalParam (url) {
  const match = url.match(OPTIONAL_PARAM_REGEXP)
  // Anything but a single optional last parameter is left for the router to reject
  if (match === null || match.index + match[0].length !== url.length) return [url]
  return [
    url.replace(OPTIONAL_PARAM_REGEXP, '$1$2'),
    url.replace(OPTIONAL_PARAM_REGEXP, '$2') || '/'
  ]
}

// '/a' -> '/a/' and '/a/' -> '/a'. Twins are registered instead of using
// find-my-way's ignoreTrailingSlash, which trims '/admin/' to '/admin' at
// lookup time and so stops it matching '/admin/*'. Wildcard endpoints
// already match their trailing-slash forms. For '/', the twin '//' is
// served as '/' by Express 5 but by a '/*' route on Express 4 and restana:
// it is registered to fail closed (see ROOT_TWIN).
const ROOT_TWIN = '//'
function trailingSlashTwin (url) {
  if (url === '/') return ROOT_TWIN
  if (url.length <= 1 || url.endsWith('*')) return null
  return url.endsWith('/') ? url.slice(0, -1) : url + '/'
}

// Characters a client percent-encodes in a path (WHATWG path percent-encode
// set: controls, space, '"', '<', '>', '`', '{', '}', and non-ASCII)
const encodedInPath = (code) =>
  code <= 32 || code >= 127 || code === 34 || code === 60 || code === 62 || code === 96 || code === 123 || code === 125
const percentEncode = (char) => {
  let encoded = ''
  for (const byte of Buffer.from(char)) {
    encoded += '%' + byte.toString(16).toUpperCase().padStart(2, '0')
  }
  return encoded
}

// Decodes percent-encoded static text ('/%C3%BCber' -> '/über') when every
// decoded character is one clients always percent-encode (controls, space,
// non-ASCII): a request holding it then carries '%' and is read both ways.
// Printable ASCII ('%7E' for '~') also travels raw, and hosts route '/~joe'
// differently from '/%7Ejoe': such text only matches as written.
const alwaysEncoded = (text) => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code > 32 && code < 127) return false
  }
  return true
}
const decodeStaticText = (text) => text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (sequence) => {
  try {
    const decoded = decodeURIComponent(sequence)
    return alwaysEncoded(decoded) ? decoded : sequence
  } catch {
    return sequence
  }
})

// Reads an endpoint path the way find-my-way parses it and returns:
// - path: the path to register. For case-insensitive matching, static text
//   is lowercased, because find-my-way compares the text that follows a
//   param in the same segment ('.pdf' in '/:name.pdf') case-sensitively.
//   Param names (req.params keys) and regex sources are kept as written.
// - key: the route's identity, used to register each route once. Param names
//   are irrelevant to it; regex sources are kept, so that conflicting regex
//   params still reach the router and are rejected there, as before.
// - paramText: whether a param is followed by text or a regex in its segment.
// - encoded: the path as clients send it ('/über' -> '/%C3%BCber'), which
//   the raw reading of a request must match too; null if it is the same.
// - decoded: the path with percent-encoded static text decoded
//   ('/%C3%BCber' -> '/über'), which the decoded reading of a request must
//   match too; null if it is the same.
function parseRoute (url, caseSensitive) {
  let path = ''
  let key = ''
  let encoded = ''
  let decoded = ''
  let staticText = ''
  let paramText = false
  let inParam = false
  let needsEncoding = false
  for (let i = 0; i < url.length; i++) {
    const char = url[i]
    if (char === ':' && url[i + 1] === ':') { // escaped ':' is static text
      path += '::'
      key += '::'
      encoded += '::'
      staticText += '::'
      paramText = paramText || inParam
      i++
    } else if (char === ':') {
      let end = i + 1
      while (end < url.length && !'/-.('.includes(url[end])) end++
      if (url[end] === '(') { // regex source, kept verbatim
        let depth = 0
        for (end; end < url.length; end++) {
          if (url[end] === '\\') {
            end++
          } else if (url[end] === '(') {
            depth++
          } else if (url[end] === ')' && --depth === 0) {
            end++
            break
          }
        }
        paramText = true
      }
      const param = url.slice(i, end)
      path += param
      key += param.replace(/^:[^(]*/, ':')
      encoded += param
      decoded += decodeStaticText(staticText) + param
      staticText = ''
      inParam = true
      i = end - 1
    } else {
      if (char === '/') {
        inParam = false
      } else if (inParam) {
        paramText = true
      }
      const code = url.codePointAt(i)
      const text = String.fromCodePoint(code)
      if (text.length === 2) i++
      const folded = caseSensitive ? text : text.toLowerCase()
      path += folded
      key += folded
      staticText += text
      if (encodedInPath(code)) {
        encoded += percentEncode(text)
        needsEncoding = true
      } else {
        encoded += text
      }
    }
  }
  decoded += decodeStaticText(staticText)
  return {
    path,
    // find-my-way reads '*' as '/*'
    key: key === '*' ? '/*' : key,
    paramText,
    encoded: needsEncoding ? encoded : null,
    decoded: decoded === url ? null : decoded
  }
}

// Express parses request targets holding '#', whitespace, NBSP or BOM with
// url.parse(), which also turns '\' into '/' and drops a '//user@host'
// prefix ('/admin\users#' is routed as '/admin/users'); restana keeps them
// in the path. Clients never send those characters: fail closed.
const PARSED_DIFFERENTLY = /[\t\n\f\r #\u00a0\ufeff]/
// Requests whose path (before '?') holds '%' or non-ASCII characters: the
// host routers read those differently from find-my-way (see rawReading)
const NEEDS_RAW_READING = /^[^?]*[%\u0080-\uffff]/
const HAS_UPPERCASE_PATH = /^[^?]*[A-Z]/

// The request target as the host routers read it. They route on the raw
// path, without percent-decoding: find-my-way decodes first, so '/%70ublic'
// matches '/public' and the Kelvin sign '%E2%84%AA' lowercases to 'k'.
// Escaping '%' and non-ASCII characters makes find-my-way match the raw
// path text.
function rawReading (url, foldCase) {
  let end = url.indexOf('?')
  if (end === -1) end = url.length
  let reading = ''
  for (let i = 0; i < end; i++) {
    const code = url.charCodeAt(i)
    if (code === 37) { // '%'
      reading += '%25'
    } else if (code > 127) {
      const char = String.fromCodePoint(url.codePointAt(i))
      if (char.length === 2) i++
      reading += percentEncode(char).replaceAll('%', '%25')
    } else {
      reading += foldCase && code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : url[i]
    }
  }
  return reading + url.slice(end)
}

// Looks a different request target up without touching the request: the
// shadow inherits method and headers (constraints), and keeps req.params
function lookupAs (router, req, res, url) {
  const shadow = Object.create(req)
  shadow.url = url
  return router.lookup(shadow, res)
}

// SECURITY: host routers strip the mount prefix from req.url, so a guard
// mounted with app.use('/api', guard) or inside a Router mounted at '/api'
// sees GET /api/secret as '/secret'. Express keeps the prefix in req.baseUrl,
// Express, connect and restana keep the request as received in
// req.originalUrl. These are the request's full-path readings: an iff()
// guard whose endpoints are written as full paths ('/api/secret') must
// still run for them.
function mountedReadings (req) {
  const url = req.url
  const readings = []
  const baseUrl = req.baseUrl
  if (typeof baseUrl === 'string' && baseUrl !== '') readings.push(baseUrl + url)
  const originalUrl = req.originalUrl
  if (typeof originalUrl === 'string' && originalUrl !== url && originalUrl !== readings[0]) {
    readings.push(originalUrl)
  }
  return readings
}

// '/api/secret' but not '/', '*', '/*' or '/:section/:id'
const startsWithStaticSegment = ({ url }) =>
  typeof url === 'string' && url.length > 1 && url[0] === '/' && !'/:*'.includes(url[1])

// Whether the endpoints match the request, or FAIL_CLOSED. Requests the
// host routers and find-my-way may read differently are read both ways:
// iff() matches if any reading does, unless() only if every reading does.
// iff() also reads the request's full path when it is mounted under a
// prefix; unless() endpoints are read relative to the mount point only: a
// full-path reading could exempt a different route from the middleware.
function matchEndpoints (entry, req, res, caseSensitive, isIff) {
  const matched = matchUrl(entry, req, res, caseSensitive, isIff)
  if (!isIff || matched !== false || entry.mounted === null) return matched

  for (const url of mountedReadings(req)) {
    const shadow = Object.create(req)
    shadow.url = url
    const mounted = matchUrl(entry.mounted, shadow, res, caseSensitive, isIff)
    if (mounted === true && Object.hasOwn(shadow, 'params')) req.params = shadow.params
    if (mounted !== false) return mounted
  }
  return false
}

function matchUrl ({ router, foldsParamText }, req, res, caseSensitive, isIff) {
  const url = req.url
  // Absolute-form ('http://host/path') and asterisk-form ('*') targets
  if (typeof url !== 'string' || url.charCodeAt(0) !== 47 || PARSED_DIFFERENTLY.test(url)) return FAIL_CLOSED // 47 is '/'

  let decoded = router.lookup(req, res)
  if (decoded === FAIL_CLOSED) return FAIL_CLOSED

  // Text after a param is registered lowercased: compare it the same way.
  // req.params is left unset: lowercased values would differ from the
  // values the host passes to its handler ('AbC' in '/docs/AbC.JSON').
  if (decoded !== true && foldsParamText && HAS_UPPERCASE_PATH.test(url)) {
    const folded = lookupAs(router, req, res, url.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()))
    if (folded === FAIL_CLOSED) return FAIL_CLOSED
    if (folded === true) decoded = true
  }

  if (!NEEDS_RAW_READING.test(url)) {
    return decoded === BAD_URL ? FAIL_CLOSED : decoded === true
  }

  const raw = lookupAs(router, req, res, rawReading(url, !caseSensitive))
  if (raw === FAIL_CLOSED) return FAIL_CLOSED
  return isIff ? (decoded === true || raw === true) : (decoded === true && raw === true)
}

// PERF: Router cache for reusing router instances (WeakMap + Map for multi-level caching)
const routerCache = new WeakMap()

// PERF: Normalized endpoint cache to avoid re-normalizing identical endpoints
// Maps endpoint objects to their normalized form
const normalizedCache = new WeakMap()

// PERF: Optimized endpoint normalization with caching
// Reuses normalized endpoints to avoid repeated object creation
function normalizeEndpoint (endpoint) {
  if (typeof endpoint === 'string') {
    return { url: endpoint, methods: ['GET'], updateParams: false }
  }

  // Check if we've already normalized this endpoint object
  if (typeof endpoint === 'object' && endpoint !== null) {
    const cached = normalizedCache.get(endpoint)
    if (cached) return cached

    const normalized = {
      methods: endpoint.methods || ['GET'],
      url: endpoint.url,
      version: endpoint.version,
      updateParams: endpoint.updateParams || false
    }

    // Cache the normalized form for future use
    normalizedCache.set(endpoint, normalized)
    return normalized
  }

  return {
    methods: endpoint.methods || ['GET'],
    url: endpoint.url,
    version: endpoint.version,
    updateParams: endpoint.updateParams || false
  }
}

module.exports = function (routerOpts = {}, routerFactory = require('find-my-way')) {
  // Case-insensitive unless explicitly disabled
  const caseSensitive = routerOpts.caseSensitive ?? false
  // Trailing slashes are tolerated through twin routes unless explicitly disabled
  const slashTwins = routerOpts.ignoreTrailingSlash !== false

  // Builds the router matching the normalized endpoints
  function buildEntry (normalized) {
    const router = routerFactory({
      ...routerOpts,
      caseSensitive,
      ignoreTrailingSlash: false,
      maxParamLength: routerOpts.maxParamLength ?? DEFAULT_MAX_PARAM_LENGTH,
      defaultRoute: defaultHandler,
      onBadUrl: badUrlHandler,
      onMaxParamLength: failClosedHandler
    })
    let foldsParamText = false

    // Expand every endpoint into the (method, path) routes it covers and
    // merge equivalent ones (e.g. '/foo', '/foo/', '/FOO'): registering
    // them twice would throw, and params are set if any of them asks
    const routes = new Map()
    const addRoute = (method, url, version, updateParams, written) => {
      const { path, key, paramText } = parseRoute(url, caseSensitive)
      foldsParamText = foldsParamText || (paramText && !caseSensitive)
      const id = `${method} ${version || ''} ${key}`
      const route = routes.get(id)
      const ambiguous = !written && url === ROOT_TWIN
      if (!route) {
        routes.set(id, { method, path, version, updateParams, written, ambiguous })
        return
      }
      route.ambiguous = route.ambiguous && ambiguous
      // Param names come from the endpoint asking for params, then
      // from the path as written rather than a generated variant
      if (updateParams ? !route.updateParams : (!route.updateParams && written && !route.written)) {
        route.path = path
        route.written = written
      }
      route.updateParams = route.updateParams || updateParams
    }

    for (const { methods, url, version, updateParams } of normalized) {
      // SECURITY: host routers answer HEAD with the GET handler, so a
      // GET route must also match HEAD or the guard is skipped for it
      const methodSet = new Set([].concat(methods))
      if (methodSet.has('GET')) methodSet.add('HEAD')

      const paths = typeof url === 'string' ? expandOptionalParam(url) : null
      for (const method of methodSet) {
        if (paths === null) { // left for the router to reject
          routes.set(Symbol('invalid'), { method, path: url, version, updateParams, written: true })
          continue
        }
        for (const path of paths) {
          // The path as written, as clients send it percent-encoded,
          // and with its percent-encoded text decoded
          const { encoded, decoded } = parseRoute(path, caseSensitive)
          const variants = [path, encoded, decoded].filter((variant) => variant !== null)
          variants.forEach((variant, index) => {
            addRoute(method, variant, version, updateParams, index === 0)
            const twin = slashTwins ? trailingSlashTwin(variant) : null
            // find-my-way reads '//' as '/' with ignoreDuplicateSlashes
            if (twin === ROOT_TWIN && routerOpts.ignoreDuplicateSlashes) return
            if (twin !== null) addRoute(method, twin, version, updateParams, false)
          })
        }
      }
    }

    // Register routes sharing path, version and handler in one call
    const registrations = new Map()
    for (const { method, path, version, updateParams, written, ambiguous } of routes.values()) {
      const id = JSON.stringify([path, version, updateParams, written, ambiguous])
      const registration = registrations.get(id)
      if (registration) {
        registration.methods.push(method)
      } else {
        registrations.set(id, { methods: [method], path, version, updateParams, written, ambiguous })
      }
    }

    const register = ({ methods, path, version, updateParams, ambiguous }) => {
      // PERF: Use pre-created handler functions instead of closures
      // Reduces memory allocations and improves cache locality
      const handler = ambiguous ? failClosedHandler : updateParams ? updateParamsHandler : noParamsHandler

      if (version) {
        router.on(methods, path, { constraints: { version } }, handler)
      } else {
        router.on(methods, path, handler)
      }
    }
    // Paths as written first: their errors are reported as before
    for (const registration of registrations.values()) {
      if (registration.written) register(registration)
    }
    // A generated variant that a router ignoring trailing slashes
    // rejects as already declared is one it treats as a registered
    // route. With strict trailing slashes (find-my-way as configured
    // here) such a conflict is real, e.g. two regex params on '/a/:b/'
    for (const registration of registrations.values()) {
      if (registration.written) continue
      try {
        register(registration)
      } catch (err) {
        if (!/already declared/.test(err && err.message) || router.ignoreTrailingSlash === false) throw err
      }
    }

    return { router, foldsParamText }
  }

  function exec (options, isIff = true) {
    const middleware = this
    let entry = null
    let customFn = null

    // PERF: Optimized option processing with early type checking
    // Reduces repeated property access and type checks
    if (typeof options === 'function') {
      customFn = options
    } else if (options) {
      // PERF: Extract endpoints with single property access
      const endpoints = Array.isArray(options) ? options : options.endpoints

      if (endpoints && endpoints.length > 0) {
        // PERF: Try to get cached router first
        let cache = routerCache.get(routerOpts)
        if (!cache) {
          cache = new Map()
          routerCache.set(routerOpts, cache)
        }

        // Cache key must serialize the full endpoint list: partial keys
        // collide and silently reuse a router built for different routes
        const cacheKey = JSON.stringify(endpoints)
        entry = cache.get(cacheKey)

        if (!entry) {
          // PERF: Normalize and register routes with optimized normalization
          // Reuses normalized endpoints from cache when possible
          const normalized = endpoints.map(normalizeEndpoint)
          entry = buildEntry(normalized)
          // Full-path readings of a mounted request are only matched against
          // endpoints that start with a static segment: one starting with a
          // param or wildcard ('/:section/:id') is written relative to the
          // mount point and would match unrelated full paths ('/api/users')
          const prefixed = normalized.filter(startsWithStaticSegment)
          entry.mounted = prefixed.length === normalized.length
            ? entry
            : prefixed.length > 0 ? buildEntry(prefixed) : null
          cache.set(cacheKey, entry)
        }
      }

      // PERF: Check custom function with single property access
      if (options.custom) {
        customFn = options.custom
      }
    }

    // PERF: Optimized execution function with minimal overhead
    // Uses early returns and pre-computed handler functions
    const result = function (req, res, next) {
      let shouldExecute = false

      if (customFn) {
        // PERF: Custom functions are fastest path (no router overhead)
        shouldExecute = customFn(req)
      } else if (entry) {
        // PERF: Router lookup is cached by find-my-way internally
        const matched = matchEndpoints(entry, req, res, caseSensitive, isIff)
        // SECURITY: when the route cannot be read at all, run the
        // middleware (fail closed) for iff() and unless() alike
        if (matched === FAIL_CLOSED) return middleware(req, res, next)
        shouldExecute = matched
      }

      // PERF: Simplified logic with early return (reduces branch prediction misses)
      // XOR-like logic: execute if (iff && shouldExecute) OR (!iff && !shouldExecute)
      if ((isIff && shouldExecute) || (!isIff && !shouldExecute)) {
        return middleware(req, res, next)
      }

      return next()
    }

    // Allow chaining
    result.iff = iff
    result.unless = unless

    return result
  }

  function iff (options) {
    return exec.call(this, options, true)
  }
  function unless (options) {
    return exec.call(this, options, false)
  }

  return function (middleware) {
    middleware.iff = iff
    middleware.unless = unless

    return middleware
  }
}
