# Introduction
[![NPM version](https://badgen.net/npm/v/middleware-if-unless)](https://www.npmjs.com/package/middleware-if-unless)
[![NPM Total Downloads](https://badgen.net/npm/dt/middleware-if-unless)](https://www.npmjs.com/package/middleware-if-unless)
[![License](https://badgen.net/npm/license/middleware-if-unless)](https://www.npmjs.com/package/middleware-if-unless)
[![TypeScript support](https://badgen.net/npm/types/middleware-if-unless)](https://www.npmjs.com/package/middleware-if-unless)
[![Github stars](https://img.shields.io/github/stars/BackendStack21/middleware-if-unless?style=flat)](https://github.com/BackendStack21/middleware-if-unless)

<img src="docs/logo.svg" width="400">  

Invokes connect-like middleware if / unless routing criteria match. 
> Inspired by the [express-unless](https://www.npmjs.com/package/express-unless) module. But a lot faster ;)

## Main features
- Advanced routes matching capabilities. Uses [find-my-way](https://www.npmjs.com/package/find-my-way) or any compatible router to match the routes. 
- `iff`: execute middleware only if routing criteria is a match. Ideal use case: API gateways (see: [fast-gateway](https://www.npmjs.com/package/fast-gateway))
- `unless`: execute middleware unless routing criteria is a match.
- Arbitraty chaining of `iff -> unless` of vice-versa.
- Low overhead, blazing fast implementation. 

# Usage 
Install
```bash
npm i middleware-if-unless
```

Extending middleware
```js 
const iu = require('middleware-if-unless')()

const middleware = function (req, res, next) {
  res.body = 'hit'

  return next()
}

// extend middleware with iff/unless capabilities
iu(middleware)
```
## unless
Execute middleware unless routing criteria is a match:
```js
const app = require('express')()
app.use(middleware.unless([
  '/not/allowed/to/hit'
]))

...
```
In this example, all requests except `[GET] /not/allowed/to/hit` will cause the middleware to be executed.

## iff
Execute middleware only if routing criteria is a match:
```js
const app = require('express')()
app.use(middleware.iff([
  {
    methods: ['POST', 'DELETE', 'PUT', 'PATCH'],
    url: '/tasks/:id'
  }
]))

...
```
In this example, only a `[POST|DELETE|PUT|PATCH] /tasks/:id` request will cause the middleware to be executed.

## Route matching
Endpoints are matched the way Express (4 and 5) and restana route requests, so a guard also covers the URL variants those frameworks send to the same handler:
- case-insensitive: `/TASKS/1` matches `/tasks/:id` (param values keep their case)
- one trailing slash is tolerated: `/tasks/1/` matches `/tasks/:id`, and `/admin/` still matches `/admin/*`
- `HEAD` is matched whenever `GET` is listed

Request targets the router cannot match reliably always run the middleware, for `iff` and `unless` alike: malformed percent-encoding, params longer than `maxParamLength`, absolute-form or `*` targets, a raw `#`, percent-encoded letters/digits/`-._~` in the path, and `%C4%B0` (`İ`) in the path when matching is case-insensitive.

String endpoints only match `GET` (and `HEAD`): list every method explicitly when the middleware enforces access control. Regex params (`/:id(^[a-z]+$)`) are matched exactly as written, so write them case-insensitively if needed. If your host router is case-sensitive or strict about trailing slashes, mirror it:
```js
const iu = require('middleware-if-unless')({ caseSensitive: true, ignoreTrailingSlash: false })
```

# More
- Website and documentation: https://iff-unless.21no.de