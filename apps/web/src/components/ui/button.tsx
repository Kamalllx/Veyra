import * as React from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/** macOS activity indicator: 12 tapered spokes fading in sequence. */
export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return (
    <span role="status" aria-label={label} className={cn('relative inline-block size-4 shrink-0', className)}>
      {Array.from({ length: 12 }, (_, i) => (
        <span
          key={i}
          aria-hidden
          className="absolute top-0 left-[calc(50%-1px)] h-[30%] w-[2px] origin-[50%_166%] rounded-full bg-current"
          style={{ transform: `rotate(${i * 30}deg)`, animation: `spinner-fade 1s linear ${(i - 12) / 12}s infinite` }}
        />
      ))}
    </span>
  );
}

const buttonVariants = cva(
  // Feedback on press (scale) is instant; colour changes ease. Apple: respond on pointer-down.
  "relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] text-[13px] font-medium select-none transition-[background-color,box-shadow,color,transform,opacity] duration-150 active:scale-[0.97] active:duration-75 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-[15px] shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/45",
  {
    variants: {
      variant: {
        // Accent push button: gradient + top highlight like a default macOS button
        default:
          'bg-[linear-gradient(180deg,color-mix(in_srgb,var(--primary)_88%,white),var(--primary))] text-primary-foreground shadow-[inset_0_0.5px_0_rgb(255_255_255/0.35),0_0_0_0.5px_color-mix(in_srgb,var(--primary)_70%,black),0_1px_2px_rgb(0_0_0/0.18)] hover:brightness-[1.06]',
        destructive:
          'bg-[linear-gradient(180deg,color-mix(in_srgb,var(--destructive)_88%,white),var(--destructive))] text-white shadow-[inset_0_0.5px_0_rgb(255_255_255/0.3),0_0_0_0.5px_color-mix(in_srgb,var(--destructive)_70%,black),0_1px_2px_rgb(0_0_0/0.18)] hover:brightness-[1.06]',
        // Standard push button
        outline:
          'bg-card text-foreground shadow-[0_0_0_0.5px_rgb(0_0_0/0.16),0_0.5px_1.5px_rgb(0_0_0/0.12),inset_0_0.5px_0_rgb(255_255_255/0.6)] hover:bg-[color-mix(in_srgb,var(--card)_92%,var(--foreground))] dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.14),0_1px_2px_rgb(0_0_0/0.4),inset_0_0.5px_0_rgb(255_255_255/0.08)] dark:bg-[#3a3a3e] dark:hover:bg-[#444448]',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-[color-mix(in_srgb,var(--secondary)_88%,var(--foreground))]',
        ghost: 'text-foreground/85 hover:bg-foreground/[0.06] hover:text-foreground active:bg-foreground/[0.1]',
        link: 'text-primary underline-offset-4 hover:underline active:scale-100',
      },
      size: {
        default: 'h-8 px-3.5',
        sm: 'h-7 gap-1 px-2.5 text-[12.5px] rounded-[6px]',
        lg: 'h-10 px-5 text-[14px] rounded-[9px]',
        icon: 'size-8',
        'icon-sm': 'size-7 rounded-[6px]',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps extends React.ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

function Button({ className, variant, size, asChild = false, loading = false, children, disabled, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {asChild ? (
        children
      ) : (
        <>
          {loading && <Spinner className="size-[15px]" />}
          {children}
        </>
      )}
    </Comp>
  );
}

export { Button, buttonVariants };
