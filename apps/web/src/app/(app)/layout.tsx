'use client';

import { AuthGate } from '@/components/app/auth';
import { AppShell } from '@/components/app/shell';
import { LiveEventsProvider } from '@/hooks/use-live-events';

function Splash() {
  return (
    <div className="flex min-h-dvh items-center justify-center" aria-busy="true">
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <span className="size-2 animate-ping rounded-full bg-primary" />
        Loading Veyra…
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
