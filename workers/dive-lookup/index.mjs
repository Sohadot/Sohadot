// Worker entry point. Bundled by Wrangler; the PSL snapshot is imported as
// a JSON module so the Worker needs no network access to validate input.
import pslRaw from '../../data/dive/psl.json';
import { createHandler } from './handler.mjs';

let handler;
export default {
  async fetch(request, env, ctx) {
    handler ??= createHandler({ pslRaw, cache: caches.default });
    return handler(request, env, ctx);
  },
};
