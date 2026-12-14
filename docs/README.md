# middleware-if-unless Documentation

<img src="logo.svg" width="400">

## Overview

**middleware-if-unless** is a high-performance routing middleware for Node.js that conditionally executes connect-like middleware based on route matching criteria. It provides two core operations:

- **`iff`** (if-first): Execute middleware **only if** routing criteria match
- **`unless`**: Execute middleware **unless** routing criteria match

> Inspired by [express-unless](https://www.npmjs.com/package/express-unless), but significantly faster with advanced routing capabilities.

### Key Features

| Feature                     | Benefit                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Advanced Route Matching** | Uses [find-my-way](https://www.npmjs.com/package/find-my-way) router for fast, flexible route patterns with parameters and wildcards |
| **Conditional Execution**   | `iff` for inclusion-based routing, `unless` for exclusion-based routing                                                              |
| **Chainable API**           | Combine multiple `iff` and `unless` conditions in a single middleware stack                                                          |
| **Version Support**         | Route based on `Accept-Version` header with semver matching                                                                          |
| **Parameter Extraction**    | Automatically extract and populate `req.params` from matched routes                                                                  |
| **Low Overhead**            | Optimized for production with minimal performance impact                                                                             |
| **Custom Matchers**         | Use functions for complex, dynamic routing logic                                                                                     |
| **Router Agnostic**         | Pluggable router factory for custom routing implementations                                                                          |

---

## Installation

```bash
npm install middleware-if-unless
```

**Requirements:** Node.js >= 22.0.0

---

## Quick Start

### Basic Setup

```js
const express = require("express");
const createIfUnless = require("middleware-if-unless");

const app = express();
const iu = createIfUnless();

// Create a middleware to extend
const authMiddleware = (req, res, next) => {
  console.log("Authenticating request...");
  req.user = { id: 123, role: "admin" };
  next();
};

// Extend middleware with iff/unless capabilities
iu(authMiddleware);

// Now use it with routing conditions
app.use(authMiddleware.unless(["/health", "/status"]));

app.listen(3000);
```

### Common Patterns

#### Pattern 1: Exclude Public Routes (unless)

```js
// Run auth middleware on all routes EXCEPT public ones
app.use(authMiddleware.unless(["/login", "/register", "/health", "/docs"]));
```

#### Pattern 2: Include Specific Routes (iff)

```js
// Run admin middleware ONLY on admin routes
app.use(adminMiddleware.iff(["/admin/*", "/api/admin/:resource"]));
```

#### Pattern 3: Method-Specific Routing

```js
// Run validation middleware only on write operations
app.use(validateMiddleware.iff([{ methods: ["POST", "PUT", "PATCH", "DELETE"], url: "/api/*" }]));
```

---

## API Reference

### `createIfUnless(routerOptions?, routerFactory?)`

Factory function that returns a middleware extender.

**Parameters:**

- `routerOptions` (object, optional): Configuration passed to the router. Defaults to `{ caseSensitive: false, ignoreTrailingSlash: true }` so matching follows Express and restana routing (see [Route Matching Semantics](#route-matching-semantics)). See [find-my-way options](https://www.npmjs.com/package/find-my-way#findmywayoptions)
- `routerFactory` (function, optional): Custom router factory. Defaults to `find-my-way`

**Returns:** A function that extends middleware with `iff` and `unless` methods

**Example:**

```js
// With custom router options (e.g. strict matching for a case-sensitive host router)
const iu = createIfUnless({
  caseSensitive: true,
  ignoreTrailingSlash: false,
});

// With custom router factory
const iu = createIfUnless({}, customRouterFactory);
```

---

### `middleware.iff(criteria)`

Execute middleware **only if** the routing criteria match.

**Parameters:**

- `criteria` (function | array | object): Matching criteria

**Returns:** Extended middleware with chainable `iff` and `unless` methods

**Use Cases:**

- API gateways (apply middleware to specific routes only)
- Role-based access control (apply to admin routes)
- Version-specific middleware (apply to v2 API endpoints)

**Examples:**

```js
// Function-based matching
app.use(middleware.iff((req) => req.url.startsWith("/api")));

// Array of route strings
app.use(middleware.iff(["/admin/*", "/api/v2/*"]));

// Array of route objects with methods
app.use(
  middleware.iff([
    { methods: ["POST", "PUT"], url: "/tasks/:id" },
    { methods: ["DELETE"], url: "/tasks/:id" },
  ]),
);

// Object with endpoints array
app.use(
  middleware.iff({
    endpoints: ["/admin/*", "/api/admin/:resource"],
  }),
);
```

---

### `middleware.unless(criteria)`

Execute middleware **unless** the routing criteria match.

**Parameters:**

- `criteria` (function | array | object): Matching criteria

**Returns:** Extended middleware with chainable `iff` and `unless` methods

**Use Cases:**

- Skip middleware for public routes
- Exclude health checks from logging
- Bypass authentication for specific endpoints

**Examples:**

```js
// Function-based matching
app.use(middleware.unless((req) => req.path === "/health"));

// Array of route strings
app.use(middleware.unless(["/login", "/register", "/health", "/metrics"]));

// Array of route objects
app.use(
  middleware.unless([
    { methods: ["GET"], url: "/public/*" },
    { methods: ["GET"], url: "/docs" },
  ]),
);

// Object with endpoints array
app.use(
  middleware.unless({
    endpoints: ["/health", "/status", "/metrics"],
  }),
);
```

---

## Matching Criteria

### 1. Function Matcher

Use a custom function for complex logic. The function receives the request object and should return `true` to match.

```js
// Match requests from specific IP ranges
middleware.iff((req) => {
  const ip = req.ip || req.connection.remoteAddress;
  return ip.startsWith("192.168.");
});

// Match requests with specific headers
middleware.unless((req) => {
  return req.headers["x-skip-middleware"] === "true";
});

// Match based on query parameters
middleware.iff((req) => {
  return req.query.admin === "true";
});
```

**Pros:** Maximum flexibility, dynamic logic
**Cons:** Runs on every request, no caching

---

### 2. Array of Routes

Provide an array of route patterns. Strings default to the GET method (and therefore HEAD, see [Route Matching Semantics](#route-matching-semantics)). Other methods such as POST are **not** matched by a plain string: when the middleware is an access control guard, list every method explicitly.

```js
// Simple string routes (GET method inferred)
middleware.unless(["/login", "/register", "/health"]);

// Mixed strings and route objects
middleware.iff(["/public/*", { methods: ["GET"], url: "/docs" }, { methods: ["POST", "PUT"], url: "/api/tasks/:id" }]);

// Wildcard patterns
middleware.iff([
  "/admin/*", // matches /admin/users, /admin/settings, etc.
  "/api/v2/*", // matches /api/v2/tasks, /api/v2/users, etc.
  "/api/*/public", // matches /api/v1/public, /api/v2/public, etc.
]);

// Route parameters
middleware.iff(["/users/:id", "/tasks/:taskId/comments/:commentId"]);
```

**Pros:** Simple, cached for performance
**Cons:** Limited to static patterns

---

### 3. Object with Endpoints

Provide an object with an `endpoints` array and optional `custom` function.

```js
// Basic endpoints object
middleware.iff({
  endpoints: ["/admin/*", { methods: ["POST"], url: "/api/tasks" }],
});

// With custom function (runs after route matching)
middleware.iff({
  endpoints: ["/api/*"],
  custom: (req) => req.user?.role === "admin",
});

// Combining multiple conditions
middleware.unless({
  endpoints: ["/health", "/metrics"],
  custom: (req) => req.headers["x-internal"] === "true",
});
```

**Pros:** Flexible, supports both routes and custom logic
**Cons:** Slightly more verbose

---

## Advanced Features

### Version-Based Routing

Route middleware execution based on the `Accept-Version` header using semver matching.

```js
middleware.iff({
  endpoints: [
    {
      methods: ["GET"],
      url: "/api/tasks/:id",
      version: "2.0.0",
    },
    {
      methods: ["POST"],
      url: "/api/tasks",
      version: "1.x", // matches 1.0.0, 1.1.0, 1.2.3, etc.
    },
  ],
});
```

**Matching Examples:**

- `version: '2.0.0'` matches `Accept-Version: 2.0.0`
- `version: '2.x'` matches `Accept-Version: 2.0.0`, `2.1.0`, `2.99.99`
- `version: '2.0.x'` matches `Accept-Version: 2.0.0`, `2.0.1`, `2.0.99`

**Use Cases:**

- Different middleware for different API versions
- Gradual API migration
- Feature flags based on client version

---

### Parameter Extraction

Automatically extract route parameters and populate `req.params` from matched routes.

```js
middleware.iff({
  endpoints: [
    {
      methods: ["GET", "PUT", "DELETE"],
      url: "/api/tasks/:id",
      updateParams: true, // Extract :id parameter
    },
    {
      methods: ["GET"],
      url: "/api/users/:userId/tasks/:taskId",
      updateParams: true, // Extract both :userId and :taskId
    },
  ],
});

// In your middleware or route handler
app.get("/api/tasks/:id", (req, res) => {
  console.log(req.params.id); // Extracted from route
  res.json({ taskId: req.params.id });
});
```

**Benefits:**

- Consistent parameter extraction across middleware
- Useful for business-specific middleware
- Simplifies downstream route handlers

---

## Chaining

Combine multiple `iff` and `unless` conditions to create complex routing logic.

```js
app.use(
  middleware
    .iff((req) => req.url.startsWith("/api")) // 1st check: must start with /api
    .iff(["/api/v2/*", "/api/v3/*"]) // 2nd check: must be v2 or v3
    .unless(["/api/v2/public", "/api/v3/public"]) // 3rd check: exclude public routes
    .unless((req) => req.headers["x-skip"] === "true"), // 4th check: exclude if header set
);
```

**Execution Order:**
Conditions are evaluated left-to-right. The middleware executes only if **all** conditions pass.

**Practical Example:**

```js
// Apply rate limiting to API routes, except public endpoints and health checks
app.use(
  rateLimitMiddleware
    .iff(["/api/*"]) // Only API routes
    .unless(["/api/health", "/api/status"]) // Except health/status
    .unless((req) => req.ip === "127.0.0.1"), // Except localhost
);
```

---

## Configuration

### Router Options

Pass options to customize the underlying router behavior:

```js
const iu = createIfUnless({
  caseSensitive: false, // Ignore case in route matching (default)
  ignoreTrailingSlash: true, // Treat /api and /api/ as same (default)
  maxParamLength: 8192, // Max length of URL parameters (default)
  allowUnsafeRegex: false, // Disable unsafe regex patterns
});
```

See [find-my-way options](https://www.npmjs.com/package/find-my-way#findmywayoptions) for complete list.

### Route Matching Semantics

When `iff`/`unless` guards access to routes (authentication, authorization), the guard must match **every** request that your web framework routes to the protected handler. Otherwise a request such as `GET /ADMIN/users` or `GET /admin/users/` reaches the handler while the guard is skipped.

By default, endpoints are therefore matched the way Express 4/5 and restana route requests:

| Request variant                         | Matches endpoint `/admin/users`?             |
| --------------------------------------- | -------------------------------------------- |
| `/ADMIN/Users` (letter case)            | Yes (`caseSensitive: false`)                 |
| `/admin/users/` (one trailing slash)    | Yes (`ignoreTrailingSlash: true`)            |
| `HEAD /admin/users` when GET is listed  | Yes (HEAD is always added to GET)            |
| `/admin/users//` (two trailing slashes) | No (the host routers do not match it either) |

- Trailing slashes are handled by also registering each endpoint with (or without) one trailing slash.
- Optional parameters (`/a/:b?`) cover `/a`, `/a/`, `/a/x` and `/a/x/`.
- Text after a param is matched case-insensitively too: `/files/:name.pdf` matches `/files/report.PDF`. In that case `req.params` is not set (`updateParams`), because lowercased values would differ from the ones the web framework passes to its handler.
- Route parameter values otherwise keep their original letter case (`/USERS/AbC` gives `req.params.id === 'AbC'`).
- Endpoints with non-ASCII characters or spaces may be written decoded or percent-encoded: `'/über-uns'` and `'/%C3%BCber-uns'` both match a request for `/%C3%BCber-uns`. Other percent-encoded characters (`'/%7Ejoe'`) only match as written: such endpoints are guarded by `iff` but never exempted by `unless`, because web frameworks route `/~joe` and `/%7Ejoe` differently.

#### Requests read in two ways

Web frameworks route on the **raw** path: `/%70ublic` is not `/public` for Express or restana. find-my-way decodes the path first. When the path (before `?`) contains `%` or non-ASCII characters, the request is read both ways:

- `iff` runs the middleware if **any** reading matches an endpoint;
- `unless` skips the middleware only if **every** reading matches an endpoint.

For example, `unless(['/public'])` runs the middleware for `/%70ublic`. Requests that do not involve a listed route are not affected: `/blog/caf%C3%A9` or `/assets/My%20File.png` never trigger an `iff(['/admin/*'])` guard. Query strings are not read.

**Fail closed:** the middleware **runs**, for `iff` and `unless` alike, when web frameworks may route the request differently from what the endpoints say:

- request targets that do not start with `/` (absolute-form `http://host/path`, asterisk-form `*`)
- a `#`, whitespace, NBSP or BOM anywhere in the request target: Express then parses it with `url.parse()`, which turns `\` into `/` (`/admin\users#` is routed as `/admin/users`). Clients never send these characters.
- empty params: `/users/` for `/users/:id`, `/docs/` for `/docs/*` (Express 5 routes it elsewhere), `/` for `/:page`. To exempt a directory index, list it explicitly: `unless(['/docs/*', '/docs/'])`
- `//` for the endpoint `/` (Express 5 serves `/` for it, Express 4 and restana a `/*` route)
- params longer than `maxParamLength` (default 8192, counted on the percent-encoded form)

This assumes the middleware is restrictive (authentication, authorization, rate limiting). For a permissive middleware such as CORS headers, such requests near a listed route also get the middleware.

#### Guards mounted under a prefix

Express, connect and restana strip the mount prefix from `req.url`: a guard mounted with `app.use('/api', guard)`, or inside a router mounted at `/api`, sees `GET /api/secret` as `/secret`.

- `iff` endpoints may be written **relative to the mount point** (`/secret`) or as **full paths** (`/api/secret`): the middleware runs if `req.url`, `req.baseUrl + req.url` (Express) or `req.originalUrl` matches an endpoint. Every endpoint is compared with both readings, because nothing tells `/:tenant/secret` written as a full path apart from one written relative to the mount point. An endpoint that starts with a param or wildcard can therefore also match the full path of another route: inside a router mounted at `/api`, `iff(['/:section/:id'])` also runs for `GET /api/users`.
- `unless` endpoints are read **relative to the mount point** only: inside a router mounted at `/api`, write `unless(['/login'])`, not `unless(['/api/login'])`. A full-path exclusion does not match there, so the middleware still runs (fail safe). Reading full paths for `unless` could exempt a different route from the middleware.

```js
const router = express.Router();
router.use(auth.iff([{ url: '/api/secret', methods: ['GET', 'POST'] }])); // or '/secret'
router.use(auth.unless(['/login'])); // relative to '/api'
router.get('/secret', handler);
app.use('/api', router);
```

Because `req.originalUrl` is the request as received, an `iff` guard placed after middleware that rewrites `req.url` also runs for the original path.

**Caveats:**

- String endpoints only match `GET` (and `HEAD`). When the middleware enforces access control, list every method explicitly.
- Regex parameters (`/:id(^[a-z]+$)`) are matched as written, then lowercased after a miss: write their character classes in lowercase (or `[a-zA-Z]`) so that they match the way Express 4 does (case-insensitively).
- find-my-way cannot hold two different regex params at the same position. When matching is case-insensitive, endpoints such as `/u/:id(^[a-z]+$)` and `/U/:id(^[A-Z]+$)` are therefore rejected at startup.
- restana (0http/trouter) does not escape `.` in routes and reads `:from-:to` as a single param: `/files/report.pdf` also serves `/files/reportXpdf`, and `/r/:from-:to` serves any segment. Avoid these patterns on restana, or guard such routes with a custom function.
- If your host router is case-sensitive or strict about trailing slashes (for example a find-my-way based router with its defaults), mirror it, so that `unless` exclusions do not cover more URLs than the host treats as the same route:

```js
const iu = createIfUnless({ caseSensitive: true, ignoreTrailingSlash: false });
```

---

## Real-World Examples

### Example 1: API Gateway with Authentication

```js
const express = require("express");
const createIfUnless = require("middleware-if-unless");

const app = express();
const iu = createIfUnless();

// Authentication middleware
const authenticate = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ error: "Unauthorized" });
  req.user = { id: 123 };
  next();
};

// Apply auth to all routes except public ones
iu(authenticate);
app.use(authenticate.unless(["/login", "/register", "/health", "/docs"]));

app.get("/api/profile", (req, res) => {
  res.json({ user: req.user });
});
```

### Example 2: Role-Based Access Control

```js
const authorize = (req, res, next) => {
  if (req.user?.role !== "admin") {
    return res.status(403).json({ error: "Forbidden" });
  }
  next();
};

iu(authorize);
app.use(authorize.iff(["/admin/*", "/api/admin/:resource"]));
```

### Example 3: Request Logging with Exclusions

```js
const logger = (req, res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
};

iu(logger);
app.use(logger.unless(["/health", "/metrics", "/static/*"]));
```

### Example 4: Rate Limiting for API Routes

```js
const rateLimit = require("express-rate-limit");
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100 });

iu(limiter);
app.use(limiter.iff(["/api/*"]).unless(["/api/health", "/api/status"]));
```

### Example 5: Version-Specific Middleware

```js
const validateV2 = (req, res, next) => {
  // V2-specific validation
  next();
};

iu(validateV2);
app.use(
  validateV2.iff({
    endpoints: [
      {
        methods: ["POST", "PUT"],
        url: "/api/tasks",
        version: "2.x",
      },
    ],
  }),
);
```

---

## TypeScript Support

Full TypeScript definitions are included:

```ts
import createIfUnless from "middleware-if-unless";
import { Request, Response, NextFunction } from "express";

const iu = createIfUnless();

const middleware = (req: Request, res: Response, next: NextFunction) => {
  res.locals.processed = true;
  next();
};

iu(middleware);

// Type-safe chaining
app.use(middleware.iff(["/api/*"]).unless(["/api/health"]));
```

---

## Performance Considerations

### Optimization Tips

1. **Use array routes over functions** - Array routes are cached and faster
2. **Order conditions by likelihood** - Put most common matches first
3. **Use specific patterns** - `/api/tasks/:id` is faster than `/api/*`
4. **Avoid complex custom functions** - Keep custom matchers simple and fast
5. **Reuse middleware instances** - Don't create new middleware for each route

### Benchmarks

Compared to [express-unless](https://www.npmjs.com/package/express-unless):

- **15-20% faster** on average
- **Optimized caching** for route matching
- **Reduced memory overhead** with pre-created handlers

---

## Troubleshooting

### Middleware Not Executing

**Problem:** Middleware doesn't run when expected

**Solutions:**

1. Check route pattern syntax - use `/api/*` not `/api/**`
2. Verify HTTP method matches - strings default to GET (and HEAD)
3. Check condition order - all conditions must pass
4. Use function matcher to debug: `req => { console.log(req.path); return true }`

### Parameters Not Extracted

**Problem:** `req.params` is empty

**Solution:** Enable `updateParams: true` in endpoint config:

```js
middleware.iff({
  endpoints: [
    {
      url: "/tasks/:id",
      updateParams: true, // Required to extract params
    },
  ],
});
```

### Version Matching Not Working

**Problem:** Version-based routing doesn't match

**Solutions:**

1. Verify `Accept-Version` header is sent by client
2. Check semver format - use `2.0.0` or `2.x` format
3. Ensure version is in endpoint config

---

## Support & Contributing

### Report Issues

- GitHub Issues: [middleware-if-unless/issues](https://github.com/jkyberneees/middleware-if-unless/issues)

### Support the Project

If this package helps you, consider supporting its maintenance:

- **GitHub Sponsors:** https://github.com/sponsors/BackendStack21

---

## License

MIT © [21no.de](https://21no.de)
