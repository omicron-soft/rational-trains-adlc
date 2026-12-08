// Imported first by a test whose samples are the fixture product's (its app's paths): the code under test reads the
// fixture's folders from the environment, the level that wins over any checkout's rational-trains.product.conf.
import { PRODUCT_KEYS } from '../../../lib/product.mjs';
import { productSettings } from './product.mjs';

for (const [key, { variable }] of Object.entries(PRODUCT_KEYS)) process.env[variable] = String(productSettings().get(key));
