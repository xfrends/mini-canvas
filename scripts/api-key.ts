/** `npm run api-key`: print the API key for /api/v1 (created if there isn't one yet). */
import { getApiKey } from '../src/lib/api-key.ts';

console.log(await getApiKey());
