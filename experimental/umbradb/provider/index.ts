// A midnight-js `PublicDataProvider` that reads UmbraDB in place of the Midnight indexer. It runs in a browser page and
// in Node: it sends HTTP requests with `fetch` and uses no other platform API.

export { MESSAGE_PREFIX, UmbraDBProviderError, UmbraDBRouteError } from "./errors.js";
export { getAllContractEvents } from "./events.js";
export { HEIGHT_LIMIT, INDEX_LIMIT, maxIdAt, packPosition, type Position, unpackPosition } from "./positions.js";
export { type UmbraDBProviderConfig, type UmbraDBPublicDataProvider, umbradbPublicDataProvider } from "./provider.js";
export type { Fetch } from "./routes.js";
