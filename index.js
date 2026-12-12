// PERF: Pre-created handler functions to reduce closure overhead
// These are reused across all route registrations
const updateParamsHandler = (req, res, params) => {
  req.params = params
  return true
}
const noParamsHandler = () => true
const defaultHandler = () => false

// SECURITY: endpoints must match every URL that connect-style host routers
// (Express 4/5, restana) send to the same handler: those routers are
// case-insensitive, accept one trailing slash and answer HEAD with the GET
// handler. A stricter matcher lets e.g. GET /SECRET, GET /secret/ or
// HEAD /secret reach a handler while an iff() guard for /secret is skipped.
// Requests the router cannot match reliably resolve to FAIL_CLOSED, which
// runs the middleware for both iff() and unless().
const FAIL_CLOSED = Symbol('middleware-if-unless.fail-closed')
const failClosedHandler = () => FAIL_CLOSED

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

// '/a' -> ['/a', '/a/'] and '/a/' -> ['/a/', '/a']. Twins are registered
// instead of using find-my-way's ignoreTrailingSlash, which trims '/admin/'
// to '/admin' at lookup time and so stops it matching '/admin/*'.
// Root and wildcard endpoints already match their trailing-slash forms.
function trailingSlashTwins (url) {
  if (url.length <= 1 || url.endsWith('*')) return [url]
  return [url, url.endsWith('/') ? url.slice(0, -1) : url + '/']
}

// Identity of a route as the router sees it, used to register each route
// once: parameter names are irrelevant and letter case too when matching is
// case-insensitive. Regex sources are kept verbatim, so conflicting regex
// parameters still reach the router and are rejected there, as before.
function routeKey (method, url, version, caseSensitive) {
  let key = ''
  for (let i = 0; i < url.length; i++) {
    const char = url[i]
    if (char === ':' && url[i + 1] === ':') {
      key += '::'
      i++
    } else if (char === ':') {
      key += ':'
      while (i + 1 < url.length && !'/-.('.includes(url[i + 1])) i++
    } else if (char === '(') {
      let depth = 0
      for (; i < url.length; i++) {
        key += url[i]
        if (url[i] === '\\') {
          key += url[++i] || ''
        } else if (url[i] === '(') {
          depth++
        } else if (url[i] === ')' && --depth === 0) {
          break
        }
      }
    } else {
      key += caseSensitive ? char : char.toLowerCase()
    }
  }
  return `${method} ${version || ''} ${key}`
}

const hexValue = (code) => {
  if (code >= 48 && code <= 57) return code - 48 // 0-9
  code |= 32 // lowercase
  if (code >= 97 && code <= 102) return code - 87 // a-f
  return -1
}
const decodedByteAt = (url, i) => {
  const high = hexValue(url.charCodeAt(i + 1))
  const low = hexValue(url.charCodeAt(i + 2))
  return high === -1 || low === -1 ? -1 : high * 16 + low
}
// RFC 3986 unreserved characters: ALPHA / DIGIT / "-" / "." / "_" / "~"
const isUnreserved = (byte) =>
  (byte >= 48 && byte <= 57) || ((byte | 32) >= 97 && (byte | 32) <= 122) ||
  byte === 45 || byte === 46 || byte === 95 || byte === 126

// SECURITY: request targets on which find-my-way and the host router may
// disagree about the route, beyond what onBadUrl/onMaxParamLength report:
// - anything but an origin-form target ('/path'): absolute-form
//   ('http://host/path') and asterisk-form ('*') are parsed differently.
// - '#': find-my-way drops everything after it, restana does not.
// - percent-encoded unreserved characters in the path: find-my-way decodes
//   them before matching, Express and restana match the raw path.
// - U+0130 when matching is case-insensitive: lowercasing it changes the
//   path length and find-my-way then misreads parameters.
function isAmbiguousTarget (url, caseSensitive) {
  if (url.charCodeAt(0) !== 47 || url.indexOf('#') !== -1) return true // 47 is '/'

  let percent = url.indexOf('%')
  const dottedI = caseSensitive ? -1 : url.indexOf('İ')
  if (percent === -1 && dottedI === -1) return false

  let pathEnd = url.indexOf('?')
  if (pathEnd === -1) pathEnd = url.length
  if (dottedI !== -1 && dottedI < pathEnd) return true

  while (percent !== -1 && percent < pathEnd) {
    const byte = decodedByteAt(url, percent)
    if (isUnreserved(byte)) return true
    // U+0130 is %C4%B0 in UTF-8
    if (!caseSensitive && byte === 0xC4 && url[percent + 3] === '%' && decodedByteAt(url, percent + 3) === 0xB0) {
      return true
    }
    percent = url.indexOf('%', percent + 1)
  }
  return false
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

  function exec (options, isIff = true) {
    const middleware = this
    let router = null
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
        router = cache.get(cacheKey)

        if (!router) {
          router = routerFactory({
            ...routerOpts,
            caseSensitive,
            ignoreTrailingSlash: false,
            defaultRoute: defaultHandler,
            onBadUrl: failClosedHandler,
            onMaxParamLength: failClosedHandler
          })

          // PERF: Normalize and register routes with optimized normalization
          // Reuses normalized endpoints from cache when possible
          const normalized = endpoints.map(normalizeEndpoint)

          // Expand every endpoint into the (method, path) routes it covers and
          // merge equivalent ones (e.g. '/foo', '/foo/', '/FOO'): registering
          // them twice would throw, and params are set if any of them asks
          const routes = new Map()
          for (const { methods, url, version, updateParams } of normalized) {
            // SECURITY: host routers answer HEAD with the GET handler, so a
            // GET route must also match HEAD or the guard is skipped for it
            const methodSet = new Set([].concat(methods))
            if (methodSet.has('GET')) methodSet.add('HEAD')

            const urls = typeof url === 'string'
              ? expandOptionalParam(url).flatMap((path) => slashTwins ? trailingSlashTwins(path) : [path])
              : [url]

            for (const method of methodSet) {
              for (const path of urls) {
                const key = typeof path === 'string' ? routeKey(method, path, version, caseSensitive) : Symbol('invalid')
                const route = routes.get(key)
                if (route) {
                  route.updateParams = route.updateParams || updateParams
                } else {
                  routes.set(key, { method, path, version, updateParams })
                }
              }
            }
          }

          // Register routes sharing path, version and handler in one call
          const registrations = new Map()
          for (const { method, path, version, updateParams } of routes.values()) {
            const id = JSON.stringify([path, version, updateParams])
            const registration = registrations.get(id)
            if (registration) {
              registration.methods.push(method)
            } else {
              registrations.set(id, { methods: [method], path, version, updateParams })
            }
          }

          for (const { methods, path, version, updateParams } of registrations.values()) {
            // PERF: Use pre-created handler functions instead of closures
            // Reduces memory allocations and improves cache locality
            const handler = updateParams ? updateParamsHandler : noParamsHandler

            if (version) {
              router.on(methods, path, { constraints: { version } }, handler)
            } else {
              router.on(methods, path, handler)
            }
          }

          cache.set(cacheKey, router)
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
      } else if (router) {
        // PERF: Router lookup is cached by find-my-way internally
        const matched = isAmbiguousTarget(req.url, caseSensitive) ? FAIL_CLOSED : router.lookup(req, res)
        // SECURITY: when the route cannot be determined reliably, run the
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
