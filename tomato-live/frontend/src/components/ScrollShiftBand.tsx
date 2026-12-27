import { useRef } from 'react';
import { motion, useScroll, useTransform } from 'framer-motion';
import { SHIFT_STRIP_BOTTOM, SHIFT_STRIP_TOP } from '../data/catalog';

/**
 * Signature "UI Scrolling Shift" showcase section:
 * Two opposing horizontal card rails that physically glide Left & Right as the user scrolls.
 */
export function ScrollShiftBand() {
  const sectionRef = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({
    target: sectionRef,
    offset: ['start end', 'end start'],
  });

  const topRowX = useTransform(scrollYProgress, [0, 1], ['2%', '-16%']);
  const bottomRowX = useTransform(scrollYProgress, [0, 1], ['-16%', '2%']);

  return (
    <section
      ref={sectionRef}
      className="relative overflow-hidden bg-gradient-to-b from-[#fafafa] via-white to-[#fafafa] py-14"
    >
      <div className="mx-auto mb-7 max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-tomato-500">
              Engineered for Peak Dinner Rush
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold text-ink sm:text-3xl">
              Real-time dispatch that shifts as fast as the city
            </h2>
          </div>
          <p className="max-w-sm text-sm text-muted">
            Scroll down to feel our opposing live rails — showcasing every reliability layer behind Tomato Live.
          </p>
        </div>
      </div>

      {/* Top row shifts LEFT on scroll */}
      <motion.div
        style={{ x: topRowX }}
        className="mb-4 flex w-max gap-4 px-4"
      >
        {[...SHIFT_STRIP_TOP, ...SHIFT_STRIP_TOP].map((item, idx) => (
          <div
            key={`top-${idx}`}
            className="flex min-w-[270px] items-center gap-3.5 rounded-2xl border border-neutral-200/80 bg-white p-2.5 shadow-card transition hover:border-tomato-200 hover:shadow-card-hover"
          >
            <img
              src={item.image}
              alt={item.label}
              className="h-14 w-14 rounded-xl object-cover"
            />
            <div>
              <span className="inline-block rounded-full bg-tomato-50 px-2 py-0.5 text-[10px] font-bold tracking-wider text-tomato-600">
                {item.tag}
              </span>
              <p className="mt-0.5 font-display text-sm font-bold text-ink">{item.label}</p>
            </div>
          </div>
        ))}
      </motion.div>

      {/* Bottom row shifts RIGHT on scroll */}
      <motion.div
        style={{ x: bottomRowX }}
        className="flex w-max gap-4 px-4"
      >
        {[...SHIFT_STRIP_BOTTOM, ...SHIFT_STRIP_BOTTOM].map((item, idx) => (
          <div
            key={`bot-${idx}`}
            className="flex min-w-[270px] items-center gap-3.5 rounded-2xl border border-neutral-200/80 bg-[#1c1c1c] p-2.5 text-white shadow-card transition hover:border-tomato-500"
          >
            <img
              src={item.image}
              alt={item.label}
              className="h-14 w-14 rounded-xl object-cover"
            />
            <div>
              <span className="inline-block rounded-full bg-tomato-500/20 px-2 py-0.5 text-[10px] font-bold tracking-wider text-tomato-400">
                {item.tag}
              </span>
              <p className="mt-0.5 font-display text-sm font-bold">{item.label}</p>
            </div>
          </div>
        ))}
      </motion.div>
    </section>
  );
}
