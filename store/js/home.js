import { initLayout, wireNewsletterForms } from '/shared/js/layout.js';
import { getProducts, getCategories } from '/shared/js/catalog.js';
import { renderProductGrid } from '/shared/js/components/product-card.js';
import { getSettings } from '/shared/js/settings.js';
import { setMeta, organisationJsonLd } from '/shared/js/seo.js';
import { isSupabaseConfigured } from '/shared/js/config.js';
import { qs, escapeHtml } from '/shared/js/dom.js';

// The three editorial corners of the house. Used as a graceful fallback when the
// catalogue is not connected yet, so the homepage never shows empty tiles.
const TILE_ORDER = ['candles', 'home-living', 'bath-body'];
const TILE_FALLBACK = {
  candles: {
    name: 'Candles',
    description: 'Hand-poured candles with a considered, slow burn.'
  },
  'home-living': {
    name: 'Home & Living',
    description: 'Textiles and objects that soften a room.'
  },
  'bath-body': {
    name: 'Bath & Body',
    description: 'Everyday washes and creams made in small batches.'
  }
};

async function renderCategoryTiles() {
  const container = qs('#category-tiles');
  if (!container) return;

  let live = [];
  try {
    live = await getCategories();
  } catch (error) {
    console.warn('[home] categories:', error.message);
  }

  const chosen = TILE_ORDER.map((slug) => {
    const match = live.find((category) => category.slug === slug);
    const fallback = TILE_FALLBACK[slug];
    return {
      slug,
      name: match?.name || fallback.name,
      description: match?.description || fallback.description,
      image_url: match?.image_url || `/assets/products/category-${slug}.svg`
    };
  });

  container.innerHTML = chosen
    .map(
      (category, index) => `
        <a class="tile reveal" href="/shop?category=${encodeURIComponent(category.slug)}">
          <img src="${escapeHtml(category.image_url)}"
               alt="${escapeHtml(category.name)}" width="800" height="1000" loading="lazy"
               onerror="this.src='/assets/products/placeholder.svg'">
          <div class="tile__body">
            <span class="tile__index">0${index + 1}</span>
            <h3>${escapeHtml(category.name)}</h3>
            <p>${escapeHtml(category.description)}</p>
            <span class="tile__cta">
              <span class="link-underline">Shop ${escapeHtml(category.name)}</span>
              <svg class="tile__arrow" viewBox="0 0 24 24" fill="none" stroke-width="1.4" aria-hidden="true">
                <path d="M4 12h15M13 6l6 6-6 6"/>
              </svg>
            </span>
          </div>
        </a>`
    )
    .join('');
}

function renderWaitingState(container) {
  container.innerHTML = `
    <div class="empty-state empty-state--editorial" style="grid-column:1/-1">
      <span class="eyebrow eyebrow--plain">The collection</span>
      <h2>Our first pieces are being prepared.</h2>
      <p>
        The shop opens shortly. In the meantime, the story behind the house and the
        makers we work with are below.
      </p>
      <div class="empty-state__actions">
        <a class="btn btn--outline" href="/about">Read our story</a>
        <a class="btn btn--ghost" href="/contact">Get in touch</a>
      </div>
    </div>`;
}

function renderLoadError(container) {
  container.innerHTML = `
    <div class="empty-state empty-state--editorial" style="grid-column:1/-1">
      <span class="eyebrow eyebrow--plain">A brief pause</span>
      <h2>The catalogue could not be loaded.</h2>
      <p>This is usually temporary. Please refresh the page or try again in a moment.</p>
      <div class="empty-state__actions">
        <button class="btn btn--outline" type="button" data-retry>Try again</button>
      </div>
    </div>`;
  container.querySelector('[data-retry]')?.addEventListener('click', () => window.location.reload());
}

async function init() {
  const settings = await initLayout();
  wireNewsletterForms();

  setMeta({
    title: 'Hasswell London — Considered objects for the modern British home',
    description:
      'Home fragrance, textiles and everyday objects chosen for the way they age. Designed in London, made in small batches by British workshops.',
    path: '/',
    jsonLd: organisationJsonLd(settings)
  });

  renderCategoryTiles().catch((error) => console.warn('[home] categories:', error.message));

  const bestContainer = qs('#best-sellers');
  const newContainer = qs('#new-arrivals');
  const newSection = newContainer?.closest('section');

  // Before Supabase is connected, show one considered waiting panel rather than
  // repeating a developer-facing error in every product grid.
  if (!isSupabaseConfigured) {
    if (bestContainer) renderWaitingState(bestContainer);
    newSection?.remove();
    return;
  }

  const [best, latest] = await Promise.allSettled([
    getProducts({ bestSeller: true, pageSize: 4, sort: 'popular' }),
    getProducts({ newArrival: true, pageSize: 4, sort: 'newest' })
  ]);

  if (best.status === 'fulfilled') {
    renderProductGrid(bestContainer, best.value.items);
  } else {
    console.error('[home] best sellers:', best.reason);
    renderLoadError(bestContainer);
  }

  if (latest.status === 'fulfilled' && latest.value.items.length) {
    renderProductGrid(newContainer, latest.value.items);
  } else if (latest.status === 'fulfilled') {
    newSection?.remove();
  } else {
    console.error('[home] new arrivals:', latest.reason);
    newSection?.remove();
  }
}

init().catch((error) => {
  console.error('[home]', error);
});
