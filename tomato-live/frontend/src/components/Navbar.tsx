import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Bike,
  ChefHat,
  Compass,
  MapPin,
  Radar,
  ShieldCheck,
  ShoppingBag,
} from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';
import type { ActiveTab } from '../types';

const NAV_ITEMS: { id: ActiveTab; label: string; icon: typeof Compass }[] = [
  { id: 'discover', label: 'Discover', icon: Compass },
  { id: 'track', label: 'Track Live', icon: Radar },
  { id: 'restaurant', label: 'Restaurant', icon: ChefHat },
  { id: 'rider', label: 'Rider', icon: Bike },
  { id: 'ops', label: 'Ops', icon: ShieldCheck },
];

export function Navbar() {
  const {
    activeTab,
    setActiveTab,
    cartCount,
    setCartOpen,
    mode,
    backendOnline,
  } = useTomatoStore();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 56);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const isOverlay = activeTab === 'discover' && !scrolled;

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
        isOverlay
          ? 'bg-gradient-to-b from-black/65 via-black/30 to-transparent py-4 text-white'
          : 'border-b border-neutral-200/80 bg-white/92 py-2.5 text-ink shadow-sm backdrop-blur-xl'
      }`}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        {/* Brand */}
        <button
          onClick={() => {
            setActiveTab('discover');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="flex items-center gap-2 focus:outline-none"
        >
          <span className="font-display text-2xl font-extrabold italic tracking-tight sm:text-3xl">
            <span className={isOverlay ? 'text-white' : 'text-tomato-500'}>tomato</span>
            <span
              className={`ml-1.5 inline-block rounded-full px-2 py-0.5 align-middle font-sans text-[10px] font-bold not-italic tracking-wider ${
                isOverlay
                  ? 'bg-white/20 text-white backdrop-blur'
                  : 'bg-tomato-50 text-tomato-600'
              }`}
            >
              LIVE
            </span>
          </span>
        </button>

        {/* City pill (desktop) */}
        <div
          className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium lg:flex ${
            isOverlay ? 'bg-white/15 text-white backdrop-blur' : 'bg-neutral-100 text-neutral-700'
          }`}
        >
          <MapPin className="h-3.5 w-3.5 text-tomato-400" />
          <span>Bengaluru • Indiranagar</span>
        </div>

        {/* Navigation tabs */}
        <nav
          className={`flex items-center gap-0.5 rounded-full p-1 ${
            isOverlay ? 'bg-black/30 backdrop-blur-md' : 'bg-neutral-100'
          }`}
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className={`relative flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-semibold transition-colors sm:px-3.5 ${
                  active
                    ? isOverlay
                      ? 'text-ink'
                      : 'text-white'
                    : isOverlay
                      ? 'text-white/85 hover:text-white'
                      : 'text-neutral-600 hover:text-ink'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="activeNavPill"
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    className={`absolute inset-0 rounded-full ${
                      isOverlay ? 'bg-white shadow-sm' : 'bg-tomato-500 shadow-float'
                    }`}
                  />
                )}
                <Icon className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10 hidden sm:inline">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right actions */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setCartOpen(true)}
            className={`relative flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold transition-transform active:scale-95 ${
              isOverlay
                ? 'bg-white text-ink hover:bg-neutral-100'
                : 'bg-tomato-500 text-white hover:bg-tomato-600 shadow-float'
            }`}
          >
            <ShoppingBag className="h-4 w-4" />
            <span className="hidden sm:inline">Cart</span>
            {cartCount > 0 && (
              <span
                className={`ml-0.5 flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[10px] font-extrabold ${
                  isOverlay ? 'bg-tomato-500 text-white' : 'bg-white text-tomato-600'
                }`}
              >
                {cartCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('ops')}
            className={`hidden items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-semibold md:flex ${
              mode === 'live' && backendOnline
                ? 'bg-emerald-500/15 text-emerald-600'
                : isOverlay
                  ? 'bg-amber-400/20 text-amber-200 backdrop-blur'
                  : 'bg-amber-50 text-amber-700'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                mode === 'live' && backendOnline ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
              }`}
            />
            {mode === 'live' && backendOnline ? 'Live API' : 'Demo Mode'}
          </button>
        </div>
      </div>
    </header>
  );
}
