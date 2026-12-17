// Express 4 does not catch errors of async handlers: a rejected promise would bypass the error
// handler and, in Node 15+, stop the whole process. This makes every route and middleware pass
// such errors to next(), like Express 5 does.
const Layer = require('express/lib/router/layer');

Layer.prototype.handle_request = function handleRequest(req, res, next) {
  const fn = this.handle;
  if (fn.length > 3) return next(); // an error handler, not a request handler
  try {
    const result = fn(req, res, next);
    if (result && typeof result.catch === 'function') result.catch((err) => next(err || new Error('Rejected')));
  } catch (err) {
    next(err);
  }
};
