import * as parse5 from 'parse5';

const sourceAttributes = {
  audio: ['src'],
  embed: ['src'],
  img: ['src', 'srcset'],
  input: ['src'],
  link: ['href', 'imagesrcset'],
  meta: ['content'],
  object: ['data'],
  script: ['src', 'href', 'xlink:href'],
  source: ['src', 'srcset'],
  track: ['src'],
  video: ['src', 'poster'],
  image: ['href', 'xlink:href'],
  use: ['href', 'xlink:href'],
};

const linkRels = new Set([
  'stylesheet', 'icon', 'mask-icon', 'apple-touch-icon',
  'apple-touch-icon-precomposed', 'apple-touch-startup-image',
  'manifest', 'prefetch', 'preload',
]);
const metaNames = {
  name: new Set([
    'msapplication-tileimage', 'msapplication-square70x70logo', 'msapplication-square150x150logo',
    'msapplication-wide310x150logo', 'msapplication-square310x310logo',
    'msapplication-config', 'msapplication-task', 'twitter:image',
  ]),
  property: new Set([
    'og:image', 'og:image:url', 'og:image:secure_url', 'og:audio',
    'og:audio:secure_url', 'og:video', 'og:video:secure_url', 'vk:image',
  ]),
  itemprop: new Set([
    'image', 'logo', 'screenshot', 'thumbnailurl', 'contenturl',
    'downloadurl', 'duringmedia', 'embedurl', 'installurl', 'layoutimage',
  ]),
};
const minimizeOptions = {
  keep_closing_tags: true,
  keep_html_and_head_opening_tags: true,
  keep_input_type_text_attr: true,
  minify_css: true,
  minify_js: true,
  preserve_brace_template_syntax: true,
  preserve_chevron_percent_template_syntax: true,
};

/**
 * Determine whether an element attribute contains a supported asset URL.
 *
 * @param {string} tag Element tag name.
 * @param {string} attribute Attribute name, including any namespace prefix.
 * @param {Array<{name: string, value: string}>} attrs Element attributes.
 * @returns {boolean} Whether the attribute should be processed.
 */
function isSource(tag, attribute, attrs) {
  if (!sourceAttributes[tag]?.includes(attribute)) return false;
  const values = Object.fromEntries(attrs.map((item) => [item.name, item.value]));
  const rels = (values.rel || '').toLowerCase().trim().split(/\s+/);
  const assetLink = rels.some((rel) => linkRels.has(rel));
  // Only process links, metadata, and scripts whose attributes identify assets.
  if (tag === 'link') {
    return assetLink || (attribute === 'href' && metaNames.itemprop.has((values.itemprop || '').toLowerCase().trim()));
  }
  if (tag === 'meta') {
    for (const [name, allowed] of Object.entries(metaNames)) {
      if (values[name]) return allowed.has(values[name].toLowerCase().trim());
    }
    return false;
  }
  if (tag === 'script' && values.type !== undefined) {
    return !values.type || ['module', 'text/javascript', 'application/javascript'].includes(values.type.trim());
  }
  return true;
}

/**
 * Check whether a non-empty URL should be resolved by Webpack.
 *
 * @param {string} value Asset URL.
 * @returns {boolean} False for external, data, fragment, and template URLs.
 */
function isLocalUrl(value) {
  return !/^(?:[a-z][a-z\d+.-]*:|\/\/|[#{}[\]*;,'§$%&(=?`´^°<>])/i.test(value);
}

/**
 * Escape a value for insertion into a double-quoted HTML attribute.
 *
 * @param {string} value Attribute value.
 * @returns {string} Escaped attribute value.
 */
function escapeAttribute(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * Map srcset candidate URLs while preserving their descriptors and separators.
 *
 * @param {string} value The srcset or imagesrcset attribute value.
 * @param {(url: string) => string} mapUrl Transforms each candidate URL.
 * @returns {string} The srcset with transformed URLs.
 * @throws {Error} If there are no candidates or a descriptor is invalid.
 */
function mapSrcset(value, mapUrl) {
  const whitespace = /[\t\n\f\r ]/;
  let position = 0;
  let previous = 0;
  let result = '';
  let candidates = 0;
  while (position < value.length) {
    // URLs can contain commas (notably data URLs); trailing commas delimit candidates.
    while (position < value.length && (whitespace.test(value[position]) || value[position] === ',')) position++;
    const start = position;
    while (position < value.length && !whitespace.test(value[position])) position++;
    let end = position;
    while (end > start && value[end - 1] === ',') end--;
    if (end > start) {
      result += value.slice(previous, start) + mapUrl(value.slice(start, end));
      previous = end;
      candidates++;
    }
    if (end < position) continue;
    const descriptorStart = position;
    let parentheses = 0;
    // Ignore commas inside parentheses while finding the end of a descriptor.
    while (position < value.length) {
      const character = value[position++];
      if (character === '(') parentheses++;
      else if (character === ')' && parentheses) parentheses--;
      else if (character === ',' && !parentheses) break;
    }
    const descriptorEnd = value[position - 1] === ',' ? position - 1 : position;
    const descriptors = value.slice(descriptorStart, descriptorEnd).trim().split(/\s+/).filter(Boolean);
    const seen = new Set();
    // Density descriptors cannot be combined with width or height descriptors.
    for (const descriptor of descriptors) {
      const suffix = descriptor.at(-1);
      const number = descriptor.slice(0, -1);
      const valid = suffix === 'x'
        ? /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(number) && Number(number) >= 0
        : (suffix === 'w' || suffix === 'h') && /^\d+$/.test(number) && Number(number) > 0;
      if (!valid || seen.has(suffix) || (suffix === 'x' && seen.size) ||
        (suffix !== 'x' && seen.has('x'))) {
        throw new Error(`Invalid srcset descriptor "${descriptor}"`);
      }
      seen.add(suffix);
    }
  }
  if (!candidates) throw new Error('srcset must contain an image candidate');
  return result + value.slice(previous);
}

/**
 * @typedef {object} HtmlLoaderOptions
 * @property {(source: string, context: import('webpack').LoaderContext<HtmlLoaderOptions>) => (string | Promise<string>)} preprocessor
 * Preprocesses the HTML using the current loader context.
 */

/**
 * Preprocess HTML and resolve supported local asset URLs through Webpack.
 *
 * The loader preserves external URLs, minifies production HTML, and supplies
 * a CommonJS module containing the resulting HTML via Webpack's async callback.
 * Processing errors are passed to that callback.
 *
 * @this {import('webpack').LoaderContext<HtmlLoaderOptions>}
 * @param {string} source Original HTML source.
 * @returns {Promise<void>} Resolves after invoking the loader callback.
 */
export default async function htmlLoader(source) {
  const callback = this.async();
  try {
    const options = this.getOptions();
    let html = await options.preprocessor(source, this);
    // Choose markers absent from the source so replacements cannot alter authored HTML.
    let prefix = '__CAWEB_HTML_ASSET_';
    while (html.includes(prefix)) prefix = `_${prefix}`;
    const imports = [];
    const replacements = [];
    /**
     * Register a local URL for import and replace it with a unique marker.
     *
     * @param {string} value Asset URL, optionally including a fragment.
     * @returns {string} A marker for local URLs or the original external URL.
     * @throws {Error} If the URL is empty.
     * @throws {URIError} If the URL contains malformed percent encoding.
     */
    const makePlaceholder = (value) => {
      if (!value) throw new Error('HTML asset URL must be non-empty');
      if (!isLocalUrl(value)) return value;
      // The equals sign keeps asset attributes quoted during minification.
      const marker = `${prefix}${imports.length}=__`;
      // Fragments identify part of an emitted asset, not a separate Webpack request.
      const hashAt = value.indexOf('#');
      const hash = hashAt === -1 ? '' : value.slice(hashAt);
      let request = hashAt === -1 ? value : value.slice(0, hashAt);
      request = decodeURI(request).replace(/[\t\n\r]/g, '').replace(/\\/g, '/');
      // A leading tilde requests a module or alias; bare paths are relative to the HTML.
      if (request.startsWith('~')) request = request.slice(1);
      else if (!request.startsWith('.') && !request.startsWith('/')) request = `./${request}`;
      imports.push({ marker, request, hash });
      return marker;
    };

    const tree = parse5.parse(html, { sourceCodeLocationInfo: true });
    let ignoreNext = false;
    /**
     * Collect attribute replacements while traversing the parsed document.
     *
     * @param {import('parse5').DefaultTreeAdapterMap['node']} node Current node.
     * @returns {void}
     */
    function visit(node) {
      if (node.nodeName === '#comment') {
        // webpackIgnore controls processing of the next element.
        const ignore = /webpackIgnore:\s*(true|false)/.exec(node.data);
        if (ignore) ignoreNext = ignore[1] === 'true';
      }
      if (node.tagName && node.sourceCodeLocation) {
        if (ignoreNext) {
          ignoreNext = false;
        } else {
          for (const attr of node.attrs) {
            const name = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
            if (!isSource(node.tagName, name, node.attrs)) continue;
            let value;
            if (name === 'srcset' || name === 'imagesrcset') {
              value = mapSrcset(attr.value, makePlaceholder);
            } else if (node.tagName === 'meta' && node.attrs.some((item) =>
              item.name === 'name' && item.value.toLowerCase() === 'msapplication-task')) {
              // Task metadata contains several fields; only icon-uri is an asset.
              value = attr.value.replace(/(^|;)(\s*icon-uri\s*=\s*)([^;]*?)(\s*)(?=;|$)/i,
                (match, separator, label, url, trailing) =>
                  `${separator}${label}${makePlaceholder(url)}${trailing}`);
            } else {
              value = makePlaceholder(attr.value.trim());
            }
            if (value === attr.value) continue;
            const location = node.sourceCodeLocation.attrs[name];
            replacements.push({
              start: location.startOffset,
              end: location.endOffset,
              value: `${name}="${escapeAttribute(value)}"`,
            });
          }
        }
      }
      for (const child of node.childNodes || []) visit(child);
      if (node.content) visit(node.content);
    }
    visit(tree);
    // Apply edits backwards so earlier parse5 source offsets remain valid.
    for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
      html = html.slice(0, replacement.start) + replacement.value + html.slice(replacement.end);
    }
    if (this.mode === 'production' || !this.mode) {
      const { default: minifyHtml } = await import('@minify-html/node');
      html = minifyHtml.minify(Buffer.from(html), minimizeOptions).toString();
    }
    let output = `let html = ${JSON.stringify(html)};\n`;
    // Resolve markers at runtime so Webpack supplies emitted URLs and the public path.
    for (const { marker, request, hash } of imports) {
      output += `html = html.replaceAll(${JSON.stringify(marker)}, () => String(require(${JSON.stringify(request)}) + ${JSON.stringify(hash)}).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"));\n`;
    }
    callback(null, `${output}module.exports = html;\n`);
  } catch (error) {
    callback(error);
  }
}
