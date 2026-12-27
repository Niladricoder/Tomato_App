import { useRef } from 'react';
import { motion, useScroll, useTransform } from 'framer-motion';
import { ArrowDown, MapPin, Search, Sparkles, Zap } from 'lucide-react';
import { useTomatoStore } from '../store/useTomatoStore';

interface HeroSectionProps {
  onExploreClick: () => void;
}

export function HeroSection({ onExploreClick }: HeroSectionProps) {
  const { searchQuery, setSearchQuery, setActiveTab } = useTomatoStore();
  const containerRef = useRef<HTMLDivElement>(null);

  // Scroll-linked parallax & UI shift
  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ['start start', 'end start'],
  });

  const bgY = useTransform(scrollYProgress, [0, 1], ['0%', '28%']);
  const bgScale = useTransform(scrollYProgress, [0, 1], [1.03, 1.16]);
  const contentY = useTransform(scrollYProgress, [0, 1], ['0%', '22%']);
  const contentOpacity = useTransform(scrollYProgress, [0, 0.78], [1, 0]);
  const badgeLeftX = useTransform(scrollYProgress, [0, 1], [0, -70]);
  const badgeRightX = useTransform(scrollYProgress, [0, 1], [0, 70]);

  return (
    <section
      ref={containerRef}
      className="relative flex min-h-[82vh] items-center justify-center overflow-hidden bg-[#141414]"
    >
      {/* Parallax Background Photography */}
      <motion.div
        style={{ y: bgY, scale: bgScale }}
        className="pointer-events-none absolute inset-0"
      >
        <img
          src="/images/hero-feast.jpg"
          alt="Signature feast spread"
          className="h-full w-full object-cover object-center opacity-75"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-black/45 to-[#fafafa]" />
      </motion.div>

      {/* Floating Scroll-Shifting Badges */}
      <motion.div
        style={{ x: badgeLeftX, opacity: contentOpacity }}
        className="pointer-events-none absolute left-[8%] top-[28%] hidden rounded-2xl border border-white/20 bg-white/12 px-4 py-3 text-white shadow-xl backdrop-blur-lg lg:block"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-tomato-500">
            <Zap className="h-4 w-4 text-white" />
          </div>
          <div>
            <p className="text-[11px] font-medium text-white/75">Redis GEO Dispatch</p>
            <p className="font-display text-sm font-bold">Sub-second Rider Match</p>
          </div>
        </div>
      </motion.div>

      <motion.div
        style={{ x: badgeRightX, opacity: contentOpacity }}
        className="pointer-events-none absolute right-[8%] top-[34%] hidden rounded-2xl border border-white/20 bg-white/12 px-4 py-3 text-white shadow-xl backdrop-blur-lg lg:block"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div>
            <p className="text-[11px] font-medium text-white/75">ACID Guarantee</p>
            <p className="font-display text-sm font-bold">Zero Double Assignment</p>
          </div>
        </div>
      </motion.div>

      {/* Center Content */}
      <motion.div
        style={{ y: contentY, opacity: contentOpacity }}
        className="relative z-10 mx-auto w-full max-w-3xl px-4 pt-20 text-center text-white"
      >
        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-xs font-semibold backdrop-blur-md"
        >
          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
          <span>Built for 50,000 orders/day • Live SSE Tracking</span>
        </motion.div>

        <motion.h1
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.08 }}
          className="font-display text-6xl font-extrabold italic tracking-tight drop-shadow-lg sm:text-7xl lg:text-8xl"
        >
          tomato
        </motion.h1>

        <motion.p
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.16 }}
          className="mx-auto mt-3 max-w-xl text-lg font-medium text-white/95 sm:text-2xl"
        >
          Discover the best food &amp; watch your rider arrive live across Bengaluru
        </motion.p>

        {/* Zomato-style unified search bar */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.24 }}
          className="mx-auto mt-8 flex max-w-2xl flex-col overflow-hidden rounded-2xl bg-white p-1.5 text-ink shadow-2xl sm:flex-row sm:items-center"
        >
          <div className="flex items-center gap-2 border-b border-neutral-200 px-3 py-2.5 sm:w-52 sm:border-b-0 sm:border-r">
            <MapPin className="h-5 w-5 shrink-0 text-tomato-500" />
            <span className="truncate text-sm font-semibold text-neutral-800">Indiranagar, BLR</span>
          </div>

          <div className="flex flex-1 items-center gap-2 px-3 py-2">
            <Search className="h-5 w-5 shrink-0 text-neutral-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onExploreClick();
              }}
              placeholder="Search for biryani, wood-fired pizza, or sushi..."
              className="w-full bg-transparent text-sm font-medium text-ink placeholder:text-neutral-400 focus:outline-none"
            />
          </div>

          <button
            onClick={onExploreClick}
            className="rounded-xl bg-tomato-500 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-tomato-600 active:scale-[0.98]"
          >
            Explore
          </button>
        </motion.div>

        {/* Quick actions */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.35 }}
          className="mt-6 flex flex-wrap items-center justify-center gap-2.5"
        >
          <button
            onClick={() => setActiveTab('track')}
            className="rounded-full border border-white/30 bg-black/35 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur transition hover:bg-white hover:text-ink"
          >
            Watch Live SSE Tracker →
          </button>
          <button
            onClick={() => setActiveTab('rider')}
            className="rounded-full border border-white/30 bg-black/35 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur transition hover:bg-white hover:text-ink"
          >
            Try Rider 30s Dispatch
          </button>
          <button
            onClick={() => setActiveTab('ops')}
            className="rounded-full border border-white/30 bg-black/35 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur transition hover:bg-white hover:text-ink"
          >
            Provision Eval Actors
          </button>
        </motion.div>

        <motion.button
          onClick={onExploreClick}
          animate={{ y: [0, 8, 0] }}
          transition={{ repeat: Infinity, duration: 2 }}
          className="mt-10 inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-800 sm:text-white/90"
        >
          <span>Scroll to shift &amp; explore</span>
          <ArrowDown className="h-3.5 w-3.5" />
        </motion.button>
      </motion.div>
    </section>
  );
}
