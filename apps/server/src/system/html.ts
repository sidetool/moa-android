import { createRequire } from 'node:module';

// Review and subtitle parsing is synchronous. Load Cheerio and its network
// dependencies on first use so they don't hold up the initial WebView request.
const require = createRequire(import.meta.url);
type Load = typeof import('cheerio').load;
let parse: Load | undefined;

export const load: Load = (...args) => {
  parse ??= (require('cheerio') as typeof import('cheerio')).load;
  return parse(...args);
};
