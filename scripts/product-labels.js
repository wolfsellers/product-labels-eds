/**
 * Etiquetas de producto (Product Labels) para un storefront de Edge Delivery con el boilerplate de
 * Commerce: lee las etiquetas vigentes de la app de App Builder, decide cuáles le tocan a cada
 * producto y las pinta sobre su imagen (PLP, PDP, recomendaciones o cualquier tarjeta).
 *
 * Instalación y uso: https://github.com/wolfsellers/product-labels-eds
 *
 * Reglas del módulo:
 * - Nunca rompe la página: si el servicio falla o no está configurado, no se pinta nada.
 * - La etiqueta va encimada (position: absolute), así que no mueve el layout (CLS).
 * - Todo lo que llega del servicio se trata como dato: el texto entra por textContent y los
 *   estilos, uno por uno con setProperty después de validarlos.
 * - Una etiqueta puede limitarse a ciertas vistas de tienda (la de esta página sale del encabezado
 *   Magento-Store-View-Code de la configuración de Catalog Service).
 * - Una etiqueta puede limitarse a ciertos grupos de cliente; el grupo actual llega del drop-in
 *   de autenticación (evento auth/group-uid) y, si cambia, las etiquetas se repintan.
 * - "Más vendidos" y "cantidad en stock" no se pueden saber en el navegador: la app las resuelve
 *   y cada una de esas condiciones llega con la lista de SKU que la cumplen.
 * - Los ajustes globales del Admin (máximo por producto, acomodo, mínimos de oferta, redondeo y
 *   productos agotados) llegan en la misma respuesta que las etiquetas.
 * - Una etiqueta con "usar para el producto padre" también se muestra en un producto complejo
 *   (configurable) cuando alguna de sus variantes cumple las condiciones.
 *
 * Es un módulo aparte (no exports nuevos en commerce.js) para que un bloque nunca importe un
 * export que un commerce.js viejo en caché del navegador no tiene.
 */
import { events } from '@dropins/tools/event-bus.js';
import { getConfigValue, getHeaders } from '@dropins/tools/lib/aem/configs.js';
import { loadCSS } from './aem.js';
import { CS_FETCH_GRAPHQL } from './commerce.js';

const CONFIG_KEY = 'product-labels-endpoint';
const CACHE_KEY = 'product-labels:v1';
const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Ancho de imagen (px / 100) para el que se diseña el tamaño del texto: la vista previa del Admin
const REFERENCE_CQW = 2.6;

const POSITIONS = new Set([
  'top-left', 'top-center', 'top-right',
  'middle-left', 'middle-center', 'middle-right',
  'bottom-left', 'bottom-center', 'bottom-right',
]);
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_PROPERTY = /^-?[a-z][a-z-]{0,39}$/;
const CSS_UNSAFE = /url\s*\(|expression\s*\(|javascript:|@|[\\<>{}]/i;
// Variables de texto: {SAVE_PERCENT}, {PRICE}, {ATTR:color}…
const TEXT_TOKEN = /\{([^{}]{1,80})\}/g;
const ATTRIBUTE_PREFIX = 'ATTR:';
const ATTRIBUTE_CODE = /^[a-z][a-z0-9_]{0,59}$/i;
const CURRENCY_CODE = /^[A-Z]{3}$/;
const MAX_VARIABLE_VALUE = 60;
// Niveles de grupos de condiciones dentro de grupos, igual que el límite del Admin
const MAX_GROUP_DEPTH = 2;

// Datos que faltan en las tarjetas: categorías y, de un producto complejo, su rango de precios
// (el modelo del PDP no trae el precio regular de un configurable).
const PRODUCT_INFO_QUERY = `query ProductLabelProductInfo($skus: [String]) {
  products(skus: $skus) {
    sku categories { slug }
    ... on ComplexProductView {
      priceRange { minimum {
        regular { amount { value currency } } final { amount { value currency } }
      } }
    }
  }
}`;

// Variantes de un producto complejo: Catalog Service las da por padre (variants(sku:)), así que
// los padres de la página se juntan con alias en una sola consulta.
const VARIANT_FIELDS = `fragment ProductLabelVariants on ProductViewVariantResults {
  variants { product {
    sku inStock attributes(roles: []) { name value }
    ... on SimpleProductView {
      price { regular { amount { value currency } } final { amount { value currency } } }
    }
  } }
}`;
// Variantes que se evalúan por padre, y padres por consulta (cuida el largo de la URL del GET)
const MAX_VARIANTS = 100;
const MAX_PARENTS_PER_QUERY = 40;
const COMPLEX_TYPE = 'ComplexProductView';

// Ajustes globales del Admin. Estos valores son los de una tienda que no ha guardado ninguno.
const DEFAULT_SETTINGS = Object.freeze({
  alignment: 'vertical',
  marginBetween: 6,
  maxLabels: 0,
  outOfStockLabelId: null,
  outOfStockOnly: false,
  rounding: 'round',
  saleMinAmount: 0,
  saleMinPercent: 0,
  severalOnSamePlace: true,
});
const ROUNDERS = { ceil: Math.ceil, floor: Math.floor, round: Math.round };
// Pantallas táctiles, sin cursor: el tooltip se abre al tocar la etiqueta
const TOUCH = window.matchMedia?.('(hover: none)') ?? { matches: false };

// Grupo de cliente: el drop-in de autenticación emite el SHA-1 del id del grupo (evento
// auth/group-uid) y las etiquetas traen sus grupos en ese mismo formato. Este es el de invitado.
const GUEST_GROUP = 'b6589fc6ab0dc82cf12099d1c2d40ab994e8410c';
const GROUP_KEY = /^[0-9a-f]{40}$/;

let labelsPromise;
let customerGroup = GUEST_GROUP;
// Lo que se pintó en cada contenedor, para repintarlo si cambia el grupo del cliente
const decorated = new WeakMap();
let settings = DEFAULT_SETTINGS;
let tooltipCount = 0;

/* ------------------------------------------------------------------ carga */

/** Solo https, o http en localhost para desarrollo. */
function safeEndpoint(value) {
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.href : null;
  } catch {
    return null;
  }
}

const within = (value, max, fallback) => (
  typeof value === 'number' && value >= 0 && value <= max ? value : fallback
);

/**
 * Ajustes que llegan del servicio, validados campo por campo. Lo que falte o no sea válido se
 * queda con su valor por defecto.
 * @param {object} [raw]
 * @returns {typeof DEFAULT_SETTINGS}
 */
export function readSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const base = DEFAULT_SETTINGS;
  return {
    alignment: source.alignment === 'horizontal' ? 'horizontal' : base.alignment,
    marginBetween: within(source.marginBetween, 50, base.marginBetween),
    maxLabels: Math.floor(within(source.maxLabels, 20, base.maxLabels)),
    outOfStockLabelId: typeof source.outOfStockLabelId === 'string'
      ? source.outOfStockLabelId
      : null,
    outOfStockOnly: source.outOfStockOnly === true,
    rounding: Object.hasOwn(ROUNDERS, String(source.rounding)) ? source.rounding : base.rounding,
    saleMinAmount: within(source.saleMinAmount, 1e6, base.saleMinAmount),
    saleMinPercent: within(source.saleMinPercent, 100, base.saleMinPercent),
    severalOnSamePlace: source.severalOnSamePlace !== false,
  };
}

function readCache() {
  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY));
    if (cached && Date.now() - cached.at < CACHE_MS && Array.isArray(cached.labels)) {
      settings = readSettings(cached.settings);
      return cached.labels;
    }
  } catch {
    // sessionStorage bloqueado o contenido inválido: se vuelve a pedir
  }
  return null;
}

async function fetchLabels() {
  let endpoint;
  try {
    endpoint = safeEndpoint(getConfigValue(CONFIG_KEY));
  } catch {
    endpoint = null;
  }
  if (!endpoint) return [];

  const cached = readCache();
  if (cached) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return [];
    const body = await response.json();
    const labels = Array.isArray(body?.labels) ? body.labels : [];
    settings = readSettings(body?.settings);
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), labels, settings }));
    } catch {
      // sin sessionStorage solo se pierde el caché
    }
    return labels;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Etiquetas vigentes, ya ordenadas por prioridad. Una sola petición por página.
 * @returns {Promise<object[]>}
 */
export function loadLabels() {
  labelsPromise = labelsPromise ?? fetchLabels();
  return labelsPromise;
}

/* ---------------------------------------------------------------- reglas */

const amountOf = (price) => {
  const amount = price?.amount;
  if (typeof amount === 'number') return amount;
  if (typeof amount?.value === 'number') return amount.value;
  return typeof price?.minimumAmount === 'number' ? price.minimumAmount : null;
};

const currencyOf = (price) => {
  const currency = price?.amount?.currency ?? price?.currency;
  return typeof currency === 'string' && CURRENCY_CODE.test(currency) ? currency : null;
};

/**
 * Reduce un producto a lo que evalúan las reglas. Acepta las tres formas que hay en el
 * storefront: ProductView de Catalog Service (home), el producto del drop-in de búsqueda
 * (PLP) y el modelo del drop-in de PDP.
 * @param {object} product
 */
export function toFacts(product) {
  const prices = product?.prices ?? product?.price ?? product?.priceRange?.minimum ?? {};
  const attributes = new Map();
  (product?.attributes ?? []).forEach((attribute) => {
    const name = String(attribute?.name ?? attribute?.id ?? '').toLowerCase();
    if (name) attributes.set(name, attribute.value);
  });
  return {
    attributes,
    categories: Array.isArray(product?.categories)
      ? product.categories.map((category) => String(category?.slug ?? category).toLowerCase())
      : null,
    currency: currencyOf(prices.final) ?? currencyOf(prices.regular),
    final: amountOf(prices.final),
    inStock: product?.inStock !== false,
    regular: amountOf(prices.regular),
    sku: String(product?.sku ?? ''),
  };
}

/**
 * El producto es complejo (configurable, agrupado o bundle). Cada forma del storefront lo dice a
 * su modo: __typename (home), typename (PLP), itemType (recomendaciones) y productType (PDP).
 * @param {object} product
 */
export function isComplex(product) {
  return product?.__typename === COMPLEX_TYPE
    || product?.typename === COMPLEX_TYPE
    || product?.itemType === COMPLEX_TYPE
    || product?.productType === 'complex';
}

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const hasValue = (value) => value !== undefined && value !== null && value !== ''
  && !(Array.isArray(value) && value.length === 0);

function discountPercent({ final, regular }) {
  if (typeof final !== 'number' || typeof regular !== 'number' || regular <= 0) return 0;
  return final < regular ? ((regular - final) / regular) * 100 : 0;
}

/**
 * Un producto cuenta como "en oferta" si tiene descuento y este alcanza los dos mínimos de los
 * ajustes globales (en dinero y en porcentaje).
 */
function isOnSale(facts, config) {
  const percent = discountPercent(facts);
  return percent > 0
    && percent >= config.saleMinPercent
    && facts.regular - facts.final >= config.saleMinAmount;
}

const RULES = {
  sku({ sku }, rule) {
    if (rule.operator === 'one_of') return (rule.values ?? []).some((value) => same(value, sku));
    if (rule.operator === 'contains') {
      return sku.toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    }
    return same(rule.value, sku) === (rule.operator !== 'is_not');
  },
  category({ categories }, rule) {
    if (!categories) return false;
    const wanted = (rule.values ?? []).map((value) => String(value).toLowerCase());
    const found = categories.some((slug) => wanted
      .some((value) => slug === value || slug.endsWith(`/${value}`)));
    return found === (rule.operator !== 'not_in');
  },
  attribute({ attributes }, rule) {
    const value = attributes.get(String(rule.attribute ?? '').toLowerCase());
    if (rule.operator === 'exists') return hasValue(value);
    if (rule.operator === 'not_exists') return !hasValue(value);
    const values = Array.isArray(value) ? value : [value];
    if (rule.operator === 'contains') {
      const needle = String(rule.value ?? '').toLowerCase();
      return values.some((item) => String(item ?? '').toLowerCase().includes(needle));
    }
    return values.some((item) => same(item, rule.value)) === (rule.operator !== 'is_not');
  },
  on_sale(facts, rule) {
    const onSale = isOnSale(facts, settings)
      && discountPercent(facts) >= (Number(rule.minPercent) || 0);
    return onSale === (rule.operator !== 'no');
  },
  is_new({ attributes }, rule, now) {
    const value = attributes.get(String(rule.attribute ?? '').toLowerCase());
    const since = hasValue(value) ? new Date(value).getTime() : NaN;
    if (Number.isNaN(since) || since > now) return false;
    return now - since <= (Number(rule.days) || 30) * DAY_MS;
  },
  stock_status({ inStock }, rule) {
    return inStock === (rule.operator !== 'out_of_stock');
  },
  // Más vendidos y cantidad en stock: la app los calcula con la API de Commerce y manda la lista
  // de SKU que cumplen (`skus`). Sin lista (Commerce no respondió), la condición no se cumple.
  bestseller({ sku }, rule) {
    if (!Array.isArray(rule.skus)) return false;
    const top = rule.skus.some((value) => same(value, sku));
    return top === (rule.operator !== 'not_top');
  },
  qty({ sku }, rule) {
    return Array.isArray(rule.skus) && rule.skus.some((value) => same(value, sku));
  },
};

/**
 * Evalúa una lista de condiciones. Una condición de tipo "group" trae su propia lista y su
 * propio modo (todas o cualquiera), y cuenta como una sola condición de la lista que la contiene.
 * @param {{match?: string, rules?: object[]}} group
 * @param {ReturnType<typeof toFacts>} facts
 * @param {number} now
 * @param {number} depth - 0 es la lista principal de la etiqueta
 */
function groupApplies(group, facts, now, depth) {
  const rules = Array.isArray(group?.rules) ? group.rules : [];
  // Sin condiciones, la etiqueta aplica a todo; un grupo vacío no aplica a nada
  if (rules.length === 0) return depth === 0;
  const test = (rule) => {
    if (rule?.type === 'group') {
      return depth < MAX_GROUP_DEPTH && groupApplies(rule, facts, now, depth + 1);
    }
    const evaluate = Object.hasOwn(RULES, rule?.type) ? RULES[rule.type] : null;
    return evaluate ? evaluate(facts, rule, now) : false;
  };
  return group.match === 'any' ? rules.some(test) : rules.every(test);
}

/**
 * @param {object} label
 * @param {ReturnType<typeof toFacts>} facts
 * @param {number} [now]
 */
export function labelApplies(label, facts, now = Date.now()) {
  return groupApplies(label?.conditions, facts, now, 0);
}

/** Código de la vista de tienda de esta página, o null si la configuración no lo trae. */
function currentStoreView() {
  try {
    const code = getHeaders('cs')?.['Magento-Store-View-Code'];
    return typeof code === 'string' && code ? code : null;
  } catch {
    return null;
  }
}

/**
 * La etiqueta es para la vista de tienda de esta página. Sin vistas, es para todas. Si la página
 * no sabe en qué vista está, una etiqueta limitada a ciertas vistas no se muestra.
 */
function forStoreView(label) {
  const views = label?.storeViews;
  if (!Array.isArray(views) || views.length === 0) return true;
  const current = currentStoreView();
  return current !== null && views.includes(current);
}

const hasGroups = (label) => Array.isArray(label?.customerGroups)
  && label.customerGroups.length > 0;

/**
 * La etiqueta es para el grupo del cliente actual. Sin grupos, es para todos. El filtro corre en
 * el navegador: personaliza, pero no oculta información (todas las etiquetas son públicas).
 */
const forCustomerGroup = (label) => !hasGroups(label)
  || label.customerGroups.includes(customerGroup);

const usesParent = (label) => label?.useForParent === true;

/**
 * Datos con los que la etiqueta le toca al producto: los del propio producto o, si la etiqueta
 * se usa para el padre, los de la primera variante que cumple. Esos datos son también los de
 * sus variables de texto, para que "-{SAVE_PERCENT}%" muestre el descuento de esa variante.
 * @returns {ReturnType<typeof toFacts>|null} null si no le toca
 */
function appliedFacts(label, facts, now) {
  if (labelApplies(label, facts, now)) return facts;
  if (!usesParent(label) || !Array.isArray(facts.variants)) return null;
  return facts.variants.find((variant) => labelApplies(label, variant, now)) ?? null;
}

/**
 * Etiquetas que le tocan al producto, por prioridad, cada una con los datos con que aplicó.
 * Una etiqueta marcada como "ocultar si ya hay una de mayor prioridad" se descarta cuando otra
 * ya aplicó.
 *
 * Con el ajuste "en un producto agotado, mostrar solo la etiqueta de agotado", a un producto
 * agotado solo le toca esa etiqueta, sin evaluar sus condiciones.
 * @param {object[]} labels
 * @param {ReturnType<typeof toFacts>} facts - con `variants` si es un producto complejo
 * @param {number} [now]
 * @returns {{label: object, facts: ReturnType<typeof toFacts>}[]}
 */
function matchEntries(labels, facts, now) {
  if (settings.outOfStockOnly && !facts.inStock) {
    return labels
      .filter((label) => label?.id === settings.outOfStockLabelId && forCustomerGroup(label)
        && forStoreView(label))
      .slice(0, 1)
      .map((label) => ({ label, facts }));
  }
  const applied = [];
  labels.forEach((label) => {
    if (!forCustomerGroup(label) || !forStoreView(label)) return;
    if (label?.isSingle && applied.length > 0) return;
    const matched = appliedFacts(label, facts, now);
    if (matched) applied.push({ label, facts: matched });
  });
  return applied;
}

/**
 * Etiquetas que le tocan al producto, por prioridad.
 * @param {object[]} labels
 * @param {ReturnType<typeof toFacts>} facts
 * @param {number} [now]
 */
export function matchLabels(labels, facts, now = Date.now()) {
  return matchEntries(labels, facts, now).map(({ label }) => label);
}

const usesCategories = (rules, depth = 0) => Array.isArray(rules) && rules.some((rule) => (
  rule?.type === 'group'
    ? depth < MAX_GROUP_DEPTH && usesCategories(rule.rules, depth + 1)
    : rule?.type === 'category'
));
const needsCategories = (labels) => labels
  .some((label) => usesCategories(label?.conditions?.rules));

const usesPrices = (rules, depth = 0) => Array.isArray(rules) && rules.some((rule) => (
  rule?.type === 'group'
    ? depth < MAX_GROUP_DEPTH && usesPrices(rule.rules, depth + 1)
    : rule?.type === 'on_sale'
));
const PRICE_TOKEN = /\{(?:SAVE_PERCENT|SAVE_AMOUNT|PRICE|SPECIAL_PRICE|FINAL_PRICE)\}/;
const textUsesPrices = (part) => PRICE_TOKEN.test(String(part?.text ?? ''));
/** Alguna etiqueta depende del precio: la condición "en oferta" o una variable de precio. */
const needsPrices = (labels) => labels.some((label) => usesPrices(label?.conditions?.rules)
  || textUsesPrices(label?.product) || textUsesPrices(label?.category)
  || PRICE_TOKEN.test(String(label?.tooltip?.text ?? '')));

// Las categorías no vienen en el PLP ni en el PDP, ni el precio regular de un configurable en el
// PDP: se piden aparte, solo si alguna etiqueta los usa, y juntando en una consulta todos los
// productos de la página.
const infoCache = new Map();
let infoBatch = [];
let infoTimer;

function flushInfo() {
  const batch = infoBatch;
  infoBatch = [];
  infoTimer = undefined;
  const skus = batch.map(({ sku }) => sku);
  CS_FETCH_GRAPHQL.fetchGraphQl(PRODUCT_INFO_QUERY, { method: 'GET', variables: { skus } })
    .then(({ data }) => {
      const bySku = new Map((data?.products ?? []).map((item) => [item.sku, item]));
      batch.forEach(({ sku, resolve }) => resolve(bySku.get(sku) ?? {}));
    })
    .catch(() => batch.forEach(({ sku, resolve }) => {
      infoCache.delete(sku);
      resolve({});
    }));
}

/**
 * Categorías y rango de precios de un producto, tal como los entrega Catalog Service.
 * @param {string} sku
 * @returns {Promise<{categories?: object[], priceRange?: object}>}
 */
function fetchProductInfo(sku) {
  if (!infoCache.has(sku)) {
    infoCache.set(sku, new Promise((resolve) => {
      infoBatch.push({ sku, resolve });
      infoTimer = infoTimer ?? setTimeout(flushInfo, 20);
    }));
  }
  return infoCache.get(sku);
}

// Las variantes tampoco vienen en las tarjetas: se piden solo si alguna etiqueta se usa para el
// padre y solo de los productos complejos, con todos los de la página en una consulta.
const variantCache = new Map();
let variantBatch = [];
let variantTimer;

function variantsQuery(count) {
  const params = [];
  const fields = [];
  for (let index = 0; index < count; index += 1) {
    params.push(`$s${index}: String!`);
    fields.push(`v${index}: variants(sku: $s${index}, pageSize: ${MAX_VARIANTS}) { ...ProductLabelVariants }`);
  }
  return `query ProductLabelVariants(${params.join(', ')}) {\n  ${fields.join('\n  ')}\n}\n${VARIANT_FIELDS}`;
}

function requestVariants(batch) {
  const variables = Object.fromEntries(batch.map(({ sku }, index) => [`s${index}`, sku]));
  CS_FETCH_GRAPHQL.fetchGraphQl(variantsQuery(batch.length), { method: 'GET', variables })
    .then(({ data }) => batch.forEach(({ sku, resolve }, index) => {
      const variants = data?.[`v${index}`]?.variants;
      // Sin datos de un padre se reintenta en el siguiente pintado, en vez de guardar "ninguna"
      if (!Array.isArray(variants)) variantCache.delete(sku);
      resolve((variants ?? []).map((variant) => variant?.product).filter((item) => item?.sku));
    }))
    .catch(() => batch.forEach(({ sku, resolve }) => {
      variantCache.delete(sku);
      resolve([]);
    }));
}

function flushVariants() {
  const batch = variantBatch;
  variantBatch = [];
  variantTimer = undefined;
  for (let start = 0; start < batch.length; start += MAX_PARENTS_PER_QUERY) {
    requestVariants(batch.slice(start, start + MAX_PARENTS_PER_QUERY));
  }
}

/**
 * Variantes de un producto complejo, tal como las entrega Catalog Service.
 * @param {string} sku - del padre
 * @returns {Promise<object[]>}
 */
function fetchVariants(sku) {
  if (!variantCache.has(sku)) {
    variantCache.set(sku, new Promise((resolve) => {
      variantBatch.push({ sku, resolve });
      variantTimer = variantTimer ?? setTimeout(flushVariants, 20);
    }));
  }
  return variantCache.get(sku);
}

/* ----------------------------------------------------- variables de texto */

// Copia del resolvedor de la app (src/common/lib/text-variables.js), que es la referencia y la que
// valida al guardar. Si cambia una, hay que cambiar la otra.

/** Idioma de la página (`<html lang>`), para el formato de los precios. */
function pageLocale() {
  const lang = document.documentElement.lang || undefined;
  try {
    return Intl.NumberFormat.supportedLocalesOf(lang ?? []).length > 0 ? lang : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Precio con el formato del idioma de la página y la moneda del producto. Sin moneda (el producto
 * no la trae) sale solo el número.
 */
function formatMoney(value, currency) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const digits = Number.isInteger(value) ? 0 : 2;
  try {
    return new Intl.NumberFormat(pageLocale(), currency ? {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: digits,
    } : { minimumFractionDigits: digits }).format(value);
  } catch {
    return null;
  }
}

/** Ahorro en dinero; 0 cuando el producto no tiene descuento. */
function savings({ final, regular }) {
  if (typeof final !== 'number' || typeof regular !== 'number' || regular <= 0) return 0;
  return final < regular ? Math.round((regular - final) * 100) / 100 : 0;
}

const TEXT_VALUES = {
  BR: () => '\n',
  FINAL_PRICE: (facts) => formatMoney(facts.final, facts.currency),
  PRICE: (facts) => formatMoney(facts.regular, facts.currency),
  SAVE_AMOUNT: (facts) => formatMoney(savings(facts) || null, facts.currency),
  SAVE_PERCENT(facts) {
    // El redondeo sale de los ajustes globales. Se quita antes el error de punto flotante, para
    // que un 20 % exacto no suba a 21 al redondear hacia arriba.
    const exact = Math.round((savings(facts) / facts.regular) * 1e8) / 1e6;
    const percent = ROUNDERS[settings.rounding](exact);
    return percent >= 1 ? String(percent) : null;
  },
  SKU: (facts) => facts.sku || null,
  SPECIAL_PRICE: (facts) => (savings(facts) > 0 ? formatMoney(facts.final, facts.currency) : null),
};

function attributeText(facts, name) {
  const code = name.slice(ATTRIBUTE_PREFIX.length);
  if (!name.startsWith(ATTRIBUTE_PREFIX) || !ATTRIBUTE_CODE.test(code)) return null;
  const value = facts.attributes?.get(code.toLowerCase());
  const text = (Array.isArray(value) ? value : [value])
    .filter((item) => item !== undefined && item !== null && item !== '')
    .map(String)
    .join(', ')
    .trim();
  return text ? text.slice(0, MAX_VARIABLE_VALUE) : null;
}

/**
 * Sustituye las variables del texto con los datos del producto. Devuelve null cuando alguna no
 * tiene valor para ese producto (no está en oferta, no tiene el atributo): la etiqueta no se
 * muestra, en vez de salir con un hueco ("-%").
 * @param {string} text
 * @param {ReturnType<typeof toFacts>} [facts]
 * @returns {string|null}
 */
export function resolveText(text, facts = {}) {
  let missing = false;
  const resolved = String(text ?? '').replace(TEXT_TOKEN, (match, name) => {
    const value = Object.hasOwn(TEXT_VALUES, name)
      ? TEXT_VALUES[name](facts)
      : attributeText(facts, name);
    if (value === null) missing = true;
    return value ?? '';
  });
  return missing ? null : resolved;
}

/* ---------------------------------------------------------------- pintado */

/** Aplica el CSS avanzado declaración por declaración, descartando lo que no sea seguro. */
function applyCss(element, css) {
  String(css ?? '').split(';').forEach((chunk) => {
    const separator = chunk.indexOf(':');
    if (separator <= 0) return;
    const property = chunk.slice(0, separator).trim().toLowerCase();
    const value = chunk.slice(separator + 1).trim();
    if (CSS_PROPERTY.test(property) && value && !CSS_UNSAFE.test(value)) {
      element.style.setProperty(property, value);
    }
  });
}

/** Rutas del sitio (/ofertas) o http(s); nunca javascript: ni //host. */
function safeLink(value) {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function safeImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Agrega a la etiqueta su tooltip: aparece al pasar el cursor o al enfocarla con el teclado
 * (solo CSS) y, en pantallas táctiles, al tocarla. Con "solo escritorio" no se muestra en
 * pantallas táctiles.
 * @param {HTMLElement} element - la etiqueta
 * @param {{color?: string, desktopOnly?: boolean, text?: string, textColor?: string}} tooltip
 * @param {ReturnType<typeof toFacts>} [facts]
 * @returns {boolean} si se agregó
 */
function addTooltip(element, tooltip, facts) {
  // Una variable sin valor para este producto: se muestra la etiqueta, sin tooltip
  const text = resolveText(tooltip?.text, facts);
  if (!text) return false;

  const bubble = document.createElement('span');
  bubble.className = 'product-label__tooltip';
  bubble.setAttribute('role', 'tooltip');
  tooltipCount += 1;
  bubble.id = `product-label-tooltip-${tooltipCount}`;
  bubble.textContent = text;
  if (HEX_COLOR.test(tooltip.color)) bubble.style.setProperty('background-color', tooltip.color);
  if (HEX_COLOR.test(tooltip.textColor)) bubble.style.setProperty('color', tooltip.textColor);

  element.classList.add('product-label--tooltip');
  element.setAttribute('aria-describedby', bubble.id);
  if (element.tagName !== 'A') element.tabIndex = 0;
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') element.blur();
  });
  element.append(bubble);

  if (tooltip.desktopOnly === true) {
    element.classList.add('product-label--tooltip-desktop');
    return true;
  }

  // Pantalla táctil: el primer toque abre el tooltip en vez de seguir el enlace de la tarjeta;
  // tocar fuera lo cierra. Si la etiqueta es un enlace, el segundo toque lo sigue.
  const close = (event) => {
    if (event && element.contains(event.target)) return;
    element.classList.remove('is-open');
    document.removeEventListener('pointerdown', close, true);
  };
  element.addEventListener('click', (event) => {
    if (!TOUCH.matches) return;
    const open = element.classList.contains('is-open');
    if (open && element.tagName === 'A') return;
    event.preventDefault();
    event.stopPropagation();
    if (open) {
      close();
    } else {
      element.classList.add('is-open');
      document.addEventListener('pointerdown', close, true);
    }
  });
  return true;
}

/**
 * Elemento de una etiqueta.
 * @param {object} part - cara de la etiqueta (producto o categoría)
 * @param {ReturnType<typeof toFacts>} [facts] - datos del producto para las variables de texto
 * @param {object} [tooltip] - tooltip de la etiqueta
 * @returns {HTMLElement|null}
 */
export function buildLabel(part, facts, tooltip) {
  if (!part) return null;
  // Una variable sin valor para este producto: la etiqueta no se muestra
  const labelText = resolveText(part.text, facts);
  if (labelText === null) return null;
  const link = safeLink(part.redirectUrl);
  const element = document.createElement(link ? 'a' : 'span');
  element.className = `product-label product-label--${['image', 'shape'].includes(part.type) ? part.type : 'text'}`;
  if (link) element.href = link;

  if (HEX_COLOR.test(part.textColor)) element.style.setProperty('color', part.textColor);
  const textSize = Number(part.textSize);
  if (textSize >= 8 && textSize <= 72) {
    element.style.setProperty('font-size', `${textSize}px`);
    // En imágenes más angostas que la de referencia el texto se reduce en proporción, para que
    // la etiqueta no se desborde. Un navegador sin unidades de contenedor ignora esta línea.
    element.style.setProperty('font-size', `min(${textSize}px, ${(textSize / REFERENCE_CQW).toFixed(2)}cqw)`);
  }
  const size = Number(part.size);
  if (part.type !== 'text' && size >= 5 && size <= 100) {
    element.style.setProperty('width', `${size}%`);
  }

  if (part.type === 'shape') {
    if (typeof part.svg !== 'string' || !part.svg.startsWith('<svg')) return null;
    element.style.setProperty('background-image', `url("data:image/svg+xml,${encodeURIComponent(part.svg)}")`);
    const ratio = Number(part.ratio);
    element.style.setProperty('aspect-ratio', ratio > 0 ? String(ratio) : '1');
  }

  if (part.type === 'image') {
    const source = safeImage(part.image);
    if (!source) return null;
    const image = document.createElement('img');
    image.src = source;
    image.alt = String(part.altTag ?? '');
    image.loading = 'lazy';
    image.decoding = 'async';
    element.append(image);
  }

  if (labelText) {
    const text = document.createElement('span');
    text.className = 'product-label__text';
    text.textContent = labelText;
    element.append(text);
  } else if (part.type === 'text') {
    return null;
  }

  applyCss(element, part.css);
  // Con tooltip no se pone `title`: el navegador mostraría dos ayudas encimadas
  const hasTooltip = tooltip ? addTooltip(element, tooltip, facts) : false;
  if (!hasTooltip && part.altTag && part.type !== 'image') element.title = String(part.altTag);
  return element;
}

// Un observador por contenedor, para soltarlo cuando las etiquetas se vuelven a pintar
const frameObservers = new WeakMap();

/**
 * Ajusta la capa de etiquetas a la caja de un elemento interno del contenedor (la imagen
 * principal de la galería del PDP, que no ocupa todo el ancho por la columna de miniaturas).
 * La capa sigue siendo hija del contenedor: así no se pierde cuando el drop-in se repinta.
 */
function fitOverlay(host, overlay, selector) {
  const apply = () => {
    const frame = host.querySelector(selector);
    if (!frame) return;
    const outer = host.getBoundingClientRect();
    const inner = frame.getBoundingClientRect();
    if (!inner.width || !inner.height) return;
    overlay.style.setProperty('inset', 'auto');
    overlay.style.setProperty('left', `${inner.left - outer.left}px`);
    overlay.style.setProperty('top', `${inner.top - outer.top}px`);
    overlay.style.setProperty('width', `${inner.width}px`);
    overlay.style.setProperty('height', `${inner.height}px`);
  };
  apply();
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(apply);
    observer.observe(host);
    frameObservers.set(host, observer);
  }
}

/**
 * Pinta las etiquetas sobre el contenedor de la imagen. Reemplaza las que hubiera.
 * @param {HTMLElement} host
 * @param {object[]} labels
 * @param {'product'|'category'} mode
 * @param {string} [frame] - selector del elemento interno al que se ajusta la capa
 * @param {ReturnType<typeof toFacts>} [facts] - datos del producto para las variables de texto
 * @param {Map<object, ReturnType<typeof toFacts>>} [factsByLabel] - datos propios de una
 *   etiqueta (la variante con que aplicó al padre); si no está, se usan `facts`
 */
export function renderLabels(host, labels, mode, frame, facts, factsByLabel) {
  frameObservers.get(host)?.disconnect();
  frameObservers.delete(host);
  host.querySelector(':scope > .product-labels')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'product-labels';
  overlay.dataset.alignment = settings.alignment;
  overlay.style.setProperty('--product-labels-gap', `${settings.marginBetween}px`);
  const slots = new Map();
  let shown = 0;

  labels.forEach((label) => {
    // Los ajustes globales cuentan las etiquetas que sí se pintan, no las que aplican
    if (settings.maxLabels > 0 && shown >= settings.maxLabels) return;
    const part = label?.[mode];
    const position = POSITIONS.has(part?.position) ? part.position : 'top-left';
    if (!settings.severalOnSamePlace && slots.has(position)) return;
    const element = buildLabel(part, factsByLabel?.get(label) ?? facts, label.tooltip);
    if (!element) return;
    shown += 1;
    if (!slots.has(position)) {
      const slot = document.createElement('div');
      slot.className = 'product-labels__slot';
      slot.dataset.position = position;
      slots.set(position, slot);
      overlay.append(slot);
    }
    slots.get(position).append(element);
  });

  if (slots.size === 0) return;
  host.classList.add('product-labels-host');
  host.append(overlay);
  if (frame) fitOverlay(host, overlay, frame);
}

/**
 * Carga, evalúa y pinta las etiquetas de un producto sobre su imagen. Se puede llamar sin
 * esperar: nunca lanza error.
 * @param {HTMLElement} host - contenedor de la imagen
 * @param {object} product
 * @param {'product'|'category'} [mode]
 * @param {object} [options]
 * @param {string} [options.frame] - selector del elemento interno al que se ajusta la capa
 */
export async function decorateLabels(host, product, mode = 'category', { frame } = {}) {
  try {
    if (!host || !product?.sku) return;
    decorated.set(host, { product, mode, frame });
    host.setAttribute('data-product-labels', '');
    const labels = await loadLabels();
    if (labels.length === 0) {
      host.querySelector(':scope > .product-labels')?.remove();
      return;
    }
    const facts = toFacts(product);
    const complex = isComplex(product);
    const withVariants = complex && labels.some(usesParent);
    // El modelo del PDP no trae el precio regular de un configurable: se toma su rango, como en
    // el PLP, para que "en oferta" y las variables de precio den lo mismo en las dos páginas.
    const withPrices = complex && facts.regular === null && needsPrices(labels);
    const withCategories = !facts.categories && needsCategories(labels);
    const [info, variants] = await Promise.all([
      withCategories || withPrices ? fetchProductInfo(facts.sku) : null,
      withVariants ? fetchVariants(facts.sku) : null,
    ]);
    if (withCategories) {
      facts.categories = (info?.categories ?? [])
        .map((category) => String(category?.slug ?? '').toLowerCase());
    }
    const minimum = info?.priceRange?.minimum;
    if (withPrices && minimum) {
      const prices = toFacts({ price: minimum });
      if (prices.regular !== null && prices.final !== null) {
        facts.regular = prices.regular;
        facts.final = prices.final;
        facts.currency = prices.currency ?? facts.currency;
      }
    }
    if (variants) {
      // Las variantes casi nunca están en una categoría: para esa condición cuentan las del padre
      facts.variants = variants.map((variant) => ({
        ...toFacts(variant),
        categories: facts.categories,
      }));
    }
    const entries = matchEntries(labels, facts, Date.now());
    renderLabels(
      host,
      entries.map(({ label }) => label),
      mode,
      frame,
      facts,
      new Map(entries.map(({ label, facts: matched }) => [label, matched])),
    );
  } catch (error) {
    console.warn('No se pudieron pintar las etiquetas del producto', error);
  }
}

/**
 * El grupo del cliente cambió (inició o cerró sesión, o su sesión se validó después del primer
 * pintado): se repintan las etiquetas, solo si alguna depende del grupo.
 */
async function repaintLabels() {
  const labels = await loadLabels();
  if (!labels.some(hasGroups)) return;
  document.querySelectorAll('[data-product-labels]').forEach((host) => {
    const painted = decorated.get(host);
    if (painted) decorateLabels(host, painted.product, painted.mode, { frame: painted.frame });
  });
}

events.on('auth/group-uid', (group) => {
  // Cualquier valor inesperado se trata como invitado
  const next = typeof group === 'string' && GROUP_KEY.test(group) ? group : GUEST_GROUP;
  if (next === customerGroup) return;
  customerGroup = next;
  repaintLabels();
}, { eager: true });

loadCSS(`${window.hlx?.codeBasePath ?? ''}/styles/product-labels.css`);
