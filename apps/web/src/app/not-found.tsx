import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="text-xl font-semibold">This page doesn’t exist</h1>
      <p className="max-w-sm text-sm text-muted-foreground">The link may be outdated, or the record may not be visible with your warehouse access.</p>
      <Link href="/dashboard" className="mt-2 text-sm font-medium text-primary hover:underline">
        Back to the control tower
      </Link>
    </div>
  );
}
