// The fixture product's facts for the reviewers' prompt, through the settings loader as every reader takes it.
import { parseFacts } from '../../lib/prompts.mjs';
import { productSettings, readProduct } from '../../ci/test/fixtures/product.mjs';

export const FACTS_FILE = /** @type {string} */ (productSettings().get('reviewFacts'));

export const PRODUCT_FACTS = parseFacts(readProduct(FACTS_FILE), FACTS_FILE);
