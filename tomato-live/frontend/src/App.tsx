import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { TomatoProvider, useTomatoStore } from './store/useTomatoStore';
import { Navbar } from './components/Navbar';
import { DiscoverView } from './components/DiscoverView';
import { CartDrawer } from './components/CartDrawer';
import { TrackingView } from './components/TrackingView';
import { RestaurantPortal } from './components/RestaurantPortal';
import { RiderConsole } from './components/RiderConsole';
import { OpsConsole } from './components/OpsConsole';
import { Footer } from './components/Footer';
import { DemoPaymentPage } from './components/DemoPaymentPage';

function ToastStack() {
  const { toasts, dismissToast } = useTomatoStore();
  return (
    <div className="fixed bottom-4 right-4 z-[60] flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0">
      <AnimatePresence>
        {toasts.map((t) => {
          const Icon =
            t.type === 'success' ? CheckCircle2 : t.type === 'error' ? AlertCircle : Info;
          const colors =
            t.type === 'success'
              ? 'border-emerald-200 bg-white text-emerald-900'
              : t.type === 'error'
                ? 'border-red-200 bg-white text-red-900'
                : 'border-neutral-200 bg-white text-ink';
          return (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 18, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40 }}
              className={`flex items-start gap-2.5 rounded-2xl border p-3.5 shadow-xl ${colors}`}
            >
              <Icon
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  t.type === 'success'
                    ? 'text-emerald-600'
                    : t.type === 'error'
                      ? 'text-red-600'
                      : 'text-tomato-500'
                }`}
              />
              <div className="flex-1">
                <p className="text-xs font-bold">{t.title}</p>
                {t.message && <p className="mt-0.5 text-[11px] opacity-80">{t.message}</p>}
              </div>
              <button onClick={() => dismissToast(t.id)} className="opacity-50 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

function AppShell() {
  const { activeTab } = useTomatoStore();
  const demoPaymentToken = new URLSearchParams(window.location.search).get('demo-payment');
  if (demoPaymentToken) {
    return <DemoPaymentPage token={demoPaymentToken} />;
  }

  return (
    <div className="min-h-screen bg-[#fafafa] text-ink">
      <Navbar />
      <main>
        {activeTab === 'discover' && <DiscoverView />}
        {activeTab === 'track' && <TrackingView />}
        {activeTab === 'restaurant' && <RestaurantPortal />}
        {activeTab === 'rider' && <RiderConsole />}
        {activeTab === 'ops' && <OpsConsole />}
      </main>
      <Footer />
      <CartDrawer />
      <ToastStack />
    </div>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <TomatoProvider>
        <AppShell />
      </TomatoProvider>
    </MotionConfig>
  );
}

export default App;
