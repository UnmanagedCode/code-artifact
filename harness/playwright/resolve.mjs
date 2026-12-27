import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.env.CC_PROJECTS_ROOT;
if (!root) throw new Error('CC_PROJECTS_ROOT is not set: export the absolute projects root');
const file = path.join(root, '.plugins', 'code-playwright', 'browser.mjs');
if (!existsSync(file)) throw new Error(`code-playwright not found at ${file}`);
export const BROWSER = pathToFileURL(file).href;

/** cc's real plugin bridge, from the checkout named by `CC_CHECKOUT`. A function, so only its callers need the variable. */
export function bridgeFile() {
  const checkout = process.env.CC_CHECKOUT;
  if (!checkout) throw new Error('CC_CHECKOUT is not set: export the absolute path of a code-conductor checkout');
  const bridge = path.join(checkout, 'web', 'src', 'features', 'views', 'pluginBridge.js');
  if (!existsSync(bridge)) throw new Error(`cc's plugin bridge not found at ${bridge}`);
  return bridge;
}
