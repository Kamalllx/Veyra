'use client';

import { AuthGate } from '@/components/app/auth';
import { AppShell, LogoGlyph } from '@/components/app/shell';
import { LiveEventsProvider } from '@/hooks/use-live-events';

/** Boot screen: the mark and a progress bar, as a Mac starts up. */
function Splash() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-9 bg-[#0b0b0d] text-white" aria-busy="true" aria-label="Loading Veyra">
      <LogoGlyph className="size-20 animate-in duration-700 fade-in-0 zoom-in-95" />
      <div className="h-[5px] w-44 overflow-hidden rounded-full bg-white/20">
        <div className="h-full origin-left rounded-full bg-white" style={{ animation: 'boot-progress 2.4s cubic-bezier(0.2, 0.7, 0.2, 1) forwards' }} />
      </div>
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGate fallback={<Splash />}>
      <LiveEventsProvider>
        <AppShell>{children}</AppShell>
      </LiveEventsProvider>
    </AuthGate>
  );
}
