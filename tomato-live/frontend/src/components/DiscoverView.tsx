import { useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronRight,
  Clock,
  Flame,
  Minus,
  Plus,
  Sparkles,
  Star,
  X,
  Zap,
} from 'lucide-react';
import { CATEGORIES, COLLECTIONS } from '../data/catalog';
import type { RestaurantCatalogItem } from '../types';
import { useTomatoStore } from '../store/useTomatoStore';
import { HeroSection } from './HeroSection';
import { ScrollShiftBand } from './ScrollShiftBand';

export function DiscoverView() {
  const { searchQuery, cart, addToCart, updateCartQty, setCartOpen, setActiveRestaurantId, restaurants, mode, setActiveTab } =
    useTomatoStore();
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [filterMode, setFilterMode] = useState<'all' | 'top-rated' | 'fast' | 'veg' | 'no-surge'>('all');
  const [activeRestaurant, setActiveRestaurant] = useState<RestaurantCatalogItem | null>(null);
  const catalogRef = useRef<HTMLDivElement>(null);

  const scrollToCatalog = () => {
    catalogRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const filteredRestaurants = useMemo(() => {
    return restaurants.filter((r) => {
      if (selectedCategory !== 'all' && !r.cuisines.includes(selectedCategory)) return false;
      if (filterMode === 'top-rated' && r.rating < 4.6) return false;
      if (filterMode === 'fast' && r.deliveryMinutes > 24) return false;
      if (filterMode === 'veg' && !r.pureVeg) return false;
      if (filterMode === 'no-surge' && r.surgeMultiplier > 1.0) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = r.name.toLowerCase().includes(q);
        const matchCuisine = r.cuisines.some((c) => c.toLowerCase().includes(q));
        const matchDish = r.menu.some((m) => m.name.toLowerCase().includes(q));
        if (!matchName && !matchCuisine && !matchDish) return false;
      }
      return true;
    });
  }, [restaurants, selectedCategory, filterMode, searchQuery]);

  const openRestaurantMenu = (r: RestaurantCatalogItem) => {
    setActiveRestaurant(r);
    setActiveRestaurantId(r.id);
  };

  return (
    <div>
      {/* Scroll-shifting parallax hero */}
      <HeroSection onExploreClick={scrollToCatalog} />

      {/* Signature opposing scroll-linked shift rails */}
      <ScrollShiftBand />

      {/* Curated Collections (Zomato-style tall photo cards) */}
      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h2 className="font-display text-2xl font-bold text-ink sm:text-3xl">Collections</h2>
            <p className="mt-1 text-sm text-muted">
              Explore curated lists of top restaurants, express kitchens, and late-night favorites
            </p>
          </div>
          <button
            onClick={scrollToCatalog}
            className="hidden items-center gap-1 text-sm font-semibold text-tomato-500 hover:text-tomato-600 sm:flex"
          >
            All restaurants <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {COLLECTIONS.map((col, idx) => (
            <motion.button
              key={col.id}
              initial={{ opacity: 0, y: 24 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: idx * 0.06 }}
              onClick={() => {
                if (col.filterTag === 'top-rated') setFilterMode('top-rated');
                else if (col.filterTag === 'fast') setFilterMode('fast');
                else {
                  setSelectedCategory(col.filterTag);
                  setFilterMode('all');
                }
                scrollToCatalog();
              }}
              className="group relative h-72 overflow-hidden rounded-2xl text-left shadow-card transition hover:shadow-card-hover"
            >
              <img
                src={col.image}
                alt={col.title}
                className="h-full w-full object-cover transition duration-500 group-hover:scale-110"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
              <div className="absolute inset-x-0 bottom-0 p-4 text-white">
                <p className="font-display text-lg font-bold leading-snug">{col.title}</p>
                <p className="mt-1 flex items-center gap-1 text-xs font-medium text-white/85">
                  {col.subtitle} <ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-1" />
                </p>
              </div>
            </motion.button>
          ))}
        </div>
      </section>

      {/* Inspiration for your first order (circular dishes) */}
      <section className="border-y border-neutral-200/70 bg-white py-10">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <h2 className="mb-6 font-display text-2xl font-bold text-ink">
            Inspiration for your first order
          </h2>
          <div className="no-scrollbar flex gap-6 overflow-x-auto pb-2">
            {CATEGORIES.map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  onClick={() => {
                    setSelectedCategory(cat.id);
                    scrollToCatalog();
                  }}
                  className="group flex shrink-0 flex-col items-center gap-2.5 focus:outline-none"
                >
                  <div
                    className={`relative h-24 w-24 overflow-hidden rounded-full p-1 transition duration-300 sm:h-28 sm:w-28 ${
                      active
                        ? 'bg-gradient-to-tr from-tomato-500 to-orange-400 shadow-float scale-105'
                        : 'bg-transparent group-hover:scale-105'
                    }`}
                  >
                    <img
                      src={cat.image}
                      alt={cat.name}
                      className="h-full w-full rounded-full object-cover ring-2 ring-white"
                    />
                  </div>
                  <span
                    className={`text-sm font-semibold ${
                      active ? 'text-tomato-600' : 'text-neutral-700 group-hover:text-ink'
                    }`}
                  >
                    {cat.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Restaurant Discovery Grid */}
      <section ref={catalogRef} className="mx-auto max-w-7xl scroll-mt-20 px-4 py-12 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display text-2xl font-bold text-ink sm:text-3xl">
              Best Food in Indiranagar
            </h2>
            <p className="text-sm text-muted">
              {filteredRestaurants.length} kitchens ready for sub-second rider dispatch
            </p>
          </div>

          {mode === 'live' && restaurants.length === 0 && (
            <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <>
                No live restaurants are linked to backend UUIDs yet.{' '}
                <button
                  onClick={() => setActiveTab('ops')}
                  className="font-bold underline underline-offset-2"
                >
                  Open Ops to provision test actors
                </button>
                .
              </>
            </div>
          )}

          <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
            {[
              { id: 'all', label: 'All' },
              { id: 'top-rated', label: 'Rating 4.6+' },
              { id: 'fast', label: 'Under 25 min' },
              { id: 'veg', label: 'Pure Veg' },
              { id: 'no-surge', label: 'Zero Surge' },
            ].map((chip) => (
              <button
                key={chip.id}
                onClick={() => setFilterMode(chip.id as typeof filterMode)}
                className={`shrink-0 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                  filterMode === chip.id
                    ? 'border-tomato-500 bg-tomato-500 text-white shadow-sm'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300'
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {filteredRestaurants.map((r, idx) => (
            <motion.article
              key={r.id}
              initial={{ opacity: 0, y: 26 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.15 }}
              transition={{ duration: 0.4, delay: (idx % 3) * 0.06 }}
              onClick={() => openRestaurantMenu(r)}
              className="group cursor-pointer overflow-hidden rounded-2xl border border-neutral-200/70 bg-white p-3 shadow-card transition duration-300 hover:-translate-y-1 hover:shadow-card-hover"
            >
              <div className="relative h-52 overflow-hidden rounded-xl">
                <img
                  src={r.image}
                  alt={r.name}
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
                />
                {r.offerText && (
                  <div className="absolute bottom-3 left-0 rounded-r-lg bg-[#256FEF] px-2.5 py-1 text-[11px] font-bold text-white shadow">
                    {r.offerText}
                  </div>
                )}
                {r.surgeMultiplier > 1.0 && (
                  <div className="absolute right-2.5 top-2.5 flex items-center gap-1 rounded-full bg-amber-500 px-2.5 py-1 text-[10px] font-bold text-white shadow">
                    <Flame className="h-3 w-3" /> {r.surgeMultiplier}x Surge
                  </div>
                )}
                <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-lg bg-white/95 px-2 py-1 text-[11px] font-bold text-ink shadow backdrop-blur">
                  <Clock className="h-3 w-3 text-tomato-500" />
                  {r.deliveryMinutes > 0 ? `${r.deliveryMinutes} min` : 'New'}
                </div>
              </div>

              <div className="px-1 pt-3">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-display text-lg font-bold text-ink group-hover:text-tomato-600">
                    {r.name}
                  </h3>
                  <span className="flex shrink-0 items-center gap-0.5 rounded-lg bg-emerald-700 px-2 py-0.5 text-xs font-bold text-white">
                    {r.rating > 0 ? (
                      <>
                        {r.rating.toFixed(1)} <Star className="h-3 w-3 fill-white" />
                      </>
                    ) : (
                      'New'
                    )}
                  </span>
                </div>

                <div className="mt-1 flex items-center justify-between text-xs text-muted">
                  <span className="truncate">{r.cuisines.join(', ') || 'Menu setup pending'}</span>
                  {r.priceForTwo > 0 && (
                    <span className="shrink-0 font-medium">₹{r.priceForTwo} for two</span>
                  )}
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-neutral-100 pt-2.5 text-[11px] font-medium text-neutral-500">
                  <span className="flex items-center gap-1">
                    <Zap className="h-3 w-3 text-tomato-500" /> {r.distanceKm} km away
                  </span>
                  <span className="flex items-center gap-1 font-semibold text-tomato-600">
                    View Menu <ChevronRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </motion.article>
          ))}
        </div>
      </section>

      {/* Restaurant Menu Modal */}
      <AnimatePresence>
        {activeRestaurant && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
            onClick={() => setActiveRestaurant(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 20 }}
              transition={{ type: 'spring', stiffness: 360, damping: 30 }}
              onClick={(e) => e.stopPropagation()}
              className="relative max-h-[86vh] w-full max-w-2xl overflow-hidden rounded-3xl bg-white shadow-2xl"
            >
              {/* Modal header banner */}
              <div className="relative h-44">
                <img
                  src={activeRestaurant.image}
                  alt={activeRestaurant.name}
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                <button
                  onClick={() => setActiveRestaurant(null)}
                  className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-ink shadow transition hover:bg-white"
                >
                  <X className="h-5 w-5" />
                </button>
                <div className="absolute bottom-4 left-5 right-5 text-white">
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-2xl font-bold">{activeRestaurant.name}</h3>
                    <span className="flex items-center gap-0.5 rounded-lg bg-emerald-600 px-2 py-0.5 text-xs font-bold">
                      {activeRestaurant.rating} <Star className="h-3 w-3 fill-white" />
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-white/85">
                    {activeRestaurant.cuisines.join(' • ')} • {activeRestaurant.deliveryMinutes} mins
                  </p>
                </div>
              </div>

              {/* Menu items */}
              <div className="max-h-[calc(86vh-11rem)] space-y-4 overflow-y-auto p-5">
                {activeRestaurant.menu.length === 0 ? (
                  <p className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-900">
                    This restaurant account is active, but its menu has not been configured yet.
                  </p>
                ) : activeRestaurant.menu.map((item) => {
                  const quantity = cart.find((cartItem) => cartItem.item.id === item.id)?.qty ?? 0;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-100 p-3 transition hover:border-tomato-200 hover:bg-tomato-50/30"
                    >
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex h-4 w-4 items-center justify-center rounded-sm border ${
                            item.veg ? 'border-emerald-600' : 'border-red-600'
                          }`}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${
                              item.veg ? 'bg-emerald-600' : 'bg-red-600'
                            }`}
                          />
                        </span>
                        {item.bestseller && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                            <Sparkles className="h-2.5 w-2.5" /> Bestseller
                          </span>
                        )}
                      </div>
                      <h4 className="mt-1 font-display text-base font-bold text-ink">{item.name}</h4>
                      <p className="mt-0.5 text-xs text-muted">{item.description}</p>
                      <p className="mt-1.5 font-display text-sm font-bold text-ink">₹{item.price}</p>
                    </div>

                    <div className="relative shrink-0">
                      <img
                        src={item.image}
                        alt={item.name}
                        className="h-24 w-24 rounded-xl object-cover shadow-sm"
                      />
                      {quantity > 0 ? (
                        <div className="absolute -bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-tomato-500 bg-white px-2 py-1 text-xs font-extrabold text-tomato-600 shadow">
                          <button
                            aria-label={`Decrease ${item.name} quantity`}
                            onClick={() => updateCartQty(item.id, -1)}
                            type="button"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span aria-live="polite">{quantity}</span>
                          <button
                            aria-label={`Increase ${item.name} quantity`}
                            onClick={() => updateCartQty(item.id, 1)}
                            type="button"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => addToCart(activeRestaurant, item)}
                          className="absolute -bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-tomato-500 bg-white px-3 py-1 text-xs font-extrabold text-tomato-600 shadow transition hover:bg-tomato-500 hover:text-white"
                        >
                          <Plus className="h-3.5 w-3.5" /> ADD
                        </button>
                      )}
                    </div>
                    </div>
                  );
                })}

                {activeRestaurant.menu.length > 0 && (
                  <button
                    onClick={() => {
                      setActiveRestaurant(null);
                      setCartOpen(true);
                    }}
                    className="w-full rounded-xl bg-tomato-500 py-3 text-sm font-bold text-white shadow-float transition hover:bg-tomato-600"
                  >
                    Open Cart &amp; Checkout →
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
