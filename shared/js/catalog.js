/**
 * Storefront catalogue client.
 *
 * Reads from the Cloudflare Worker API (D1) instead of Supabase. The shapes
 * returned by /api/catalog/* intentionally mirror the previous PostgREST
 * selects so the product cards and product page did not need rewriting.
 */

async function apiGet(path, params = {}) {
  const url = new URL(path, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '' || value === false) continue;
    url.searchParams.set(key, value === true ? '1' : String(value));
  }

  let response;
  try {
    response = await fetch(url, { headers: { accept: 'application/json' } });
  } catch {
    throw new Error('We could not reach the shop. Check your connection and try again.');
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    throw new Error(payload?.error?.message || `Request failed (${response.status}).`);
  }
  return payload;
}

export function mapProduct(row) {
  if (!row) return null;
  const images = [...(row.product_images ?? [])].sort(
    (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.sort_order - b.sort_order
  );
  const variants = [...(row.product_variants ?? [])]
    .filter((variant) => variant.is_active)
    .sort((a, b) => a.sort_order - b.sort_order);
  const categories = (row.product_categories ?? [])
    .map((link) => link.categories)
    .filter(Boolean);

  return {
    ...row,
    images: images.length ? images : [{ url: '/assets/products/placeholder.svg', alt: row.name, is_primary: true }],
    primaryImage: images[0]?.url ?? '/assets/products/placeholder.svg',
    variants,
    hasVariants: variants.length > 0,
    categories,
    category: categories[0] ?? null,
    inStock: row.availability !== 'out_of_stock' && row.availability !== 'unavailable',
    lowStock: row.availability === 'low_stock',
    onSale: Boolean(row.compare_at_price_minor && row.compare_at_price_minor > row.price_minor)
  };
}

export async function getCategories() {
  const data = await apiGet('/api/catalog/categories');
  return data.items ?? [];
}

export async function getCategoryCounts() {
  try {
    const categories = await getCategories();
    return categories.reduce((acc, category) => {
      acc[category.id] = category.product_count ?? 0;
      return acc;
    }, {});
  } catch (error) {
    console.warn('[catalog] category counts unavailable:', error.message);
    return {};
  }
}

/** Total number of active products, independent of category assignments. */
export async function getCatalogueTotal() {
  try {
    const data = await apiGet('/api/catalog/products', { pageSize: 1 });
    return Number(data.total) || 0;
  } catch (error) {
    console.warn('[catalog] catalogue total unavailable:', error.message);
    return 0;
  }
}

export async function getProducts({
  categorySlug = null,
  search = '',
  sort = 'featured',
  page = 1,
  pageSize = 12,
  featured = false,
  bestSeller = false,
  newArrival = false,
  inStockOnly = false,
  excludeId = null
} = {}) {
  const data = await apiGet('/api/catalog/products', {
    category: categorySlug,
    search,
    sort,
    page: Math.max(1, Number(page) || 1),
    pageSize: Math.min(48, Math.max(1, Number(pageSize) || 12)),
    featured: featured ? '1' : '',
    best: bestSeller ? '1' : '',
    new: newArrival ? '1' : '',
    in_stock: inStockOnly ? '1' : '',
    exclude: excludeId
  });

  return {
    items: (data.items ?? []).map(mapProduct),
    total: data.total ?? 0,
    page: data.page ?? 1,
    pageSize: data.pageSize ?? 12,
    totalPages: data.totalPages ?? 1
  };
}

export async function getProductBySlug(slug) {
  const data = await apiGet('/api/catalog/product', { slug });
  return data.product ? mapProduct(data.product) : null;
}

export async function getRelatedProducts(product, limit = 4) {
  if (!product) return [];
  const categorySlug = product?.category?.slug;

  if (categorySlug) {
    const result = await getProducts({ categorySlug, pageSize: Math.min(12, limit + 1) });
    const related = result.items.filter((item) => item.id !== product.id).slice(0, limit);
    if (related.length) return related;
  }

  const result = await getProducts({ sort: 'popular', pageSize: Math.min(12, limit + 1) });
  return result.items.filter((item) => item.id !== product.id).slice(0, limit);
}

export async function getProductStock(productId) {
  if (!productId) return null;
  try {
    const data = await apiGet('/api/catalog/stock', { productId });
    return data.items ?? [];
  } catch (error) {
    console.warn('[catalog] stock unavailable:', error.message);
    return null;
  }
}

export async function getProductReviews() {
  // Reserved for a future verified-purchase review module.
  return [];
}
