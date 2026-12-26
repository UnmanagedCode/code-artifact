/** show_artifact: checks the call and describes the chat widget that draws it. Stores nothing: the page draws from the call's arguments. */
import { Refusal } from './refusal.js';
import { bad, checkKeys, int, str } from './args.js';

// Permanent: every chat that showed a page keeps naming this path and passing `arguments.html`. Never rename either.
export const SHOW_PATH = '/widget/show';
export const FITS = ['stretch', 'scale', 'fixed'];
export const WIDTH = { min: 40, max: 2000, default: 720 };
export const HEIGHT = { min: 20, max: 2000 };
export const TITLE_MAX = 120;

/**
 * The widget's `{title, fit, height?, width?}` with defaults applied. `height` is present only when the call gives one;
 * without it cc follows the page. The checks repeat the manifest's because cc silently ignores a bad widget, and the text
 * would then claim a page nobody sees.
 */
export function show(args, { widgetVersion } = {}) {
  if (!widgetVersion) {
    throw new Refusal('WIDGETS_UNSUPPORTED', 'the page was NOT shown: code-conductor cannot show a page in the chat for this call. Publish it with publish_artifact and give the user the link, or say it in text.');
  }
  checkKeys(args, ['html', 'title', 'fit', 'width', 'height']);
  str(args, 'html', { required: true });
  const title = str(args, 'title', { max: TITLE_MAX, pattern: /\S/, required: true });
  const fit = args.fit === undefined ? FITS[0] : args.fit;
  if (!FITS.includes(fit)) throw bad(`fit must be one of ${FITS.join(', ')}`);
  const width = int(args, 'width', WIDTH) ?? WIDTH.default;
  const height = int(args, 'height', HEIGHT);
  return { title, fit, ...(height === undefined ? {} : { height }), ...(fit === 'stretch' ? {} : { width }) };
}
