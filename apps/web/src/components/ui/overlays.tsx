'use client';

import * as React from 'react';
import { Dialog as DialogPrimitive, DropdownMenu as MenuPrimitive, Select as SelectPrimitive } from 'radix-ui';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { cn } from '@/lib/utils';

// ---------------------------------------------------------------- Dialog

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

/** Modal panel: dims to focus (Apple: "dim to focus"), materialises with scale + blur. */
export function DialogContent({
  className,
  children,
  size = 'md',
  hideClose = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { size?: 'sm' | 'md' | 'lg' | 'xl'; hideClose?: boolean }) {
  const width = { sm: 'sm:max-w-md', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl' }[size];
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/25 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-150 dark:bg-black/45" />
      <DialogPrimitive.Content
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-2xl bg-card p-5 shadow-window outline-none data-[state=open]:animate-materialize-in data-[state=closed]:animate-materialize-out',
          width,
          className,
        )}
        {...props}
      >
        {children}
        {!hideClose && (
          <DialogPrimitive.Close className="absolute top-3.5 right-3.5 flex size-6 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.12] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-primary/40">
            <X className="size-3.5" strokeWidth={2.5} />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1 pr-8', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end', className)} {...props} />;
}

export function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('text-[15px] font-semibold', className)} {...props} />;
}

export function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-[13px] text-muted-foreground', className)} {...props} />;
}

// ---------------------------------------------------------------- Sheet (side panel)

/** Slide-over panel: enters and exits along the same edge (spatial consistency). */
export function SheetContent({ className, children, side = 'right', ...props }: React.ComponentProps<typeof DialogPrimitive.Content> & { side?: 'right' | 'left' }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 dark:bg-black/40" />
      <DialogPrimitive.Content
        className={cn(
          'fixed inset-y-2 z-50 flex w-[calc(100%-1rem)] flex-col gap-4 overflow-y-auto rounded-2xl bg-card p-5 shadow-window outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:duration-[420ms] data-[state=closed]:duration-200 data-[state=open]:ease-[var(--ease-out-quint)] sm:max-w-xl',
          side === 'right' ? 'right-2 data-[state=closed]:slide-out-to-right-full data-[state=open]:slide-in-from-right-full' : 'left-2 data-[state=closed]:slide-out-to-left-full data-[state=open]:slide-in-from-left-full',
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close className="absolute top-3.5 right-3.5 flex size-6 items-center justify-center rounded-full bg-foreground/[0.06] text-muted-foreground transition-colors outline-none hover:bg-foreground/[0.12] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-primary/40">
          <X className="size-3.5" strokeWidth={2.5} />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

// ---------------------------------------------------------------- Dropdown menu

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;
export const DropdownMenuGroup = MenuPrimitive.Group;
export const DropdownMenuSub = MenuPrimitive.Sub;

const menuSurface =
  'material-thick material-edge z-50 min-w-48 overflow-hidden rounded-[10px] p-[5px] text-popover-foreground data-[state=open]:animate-materialize-in data-[state=closed]:animate-materialize-out';

export function DropdownMenuContent({ className, sideOffset = 6, align = 'end', ...props }: React.ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content sideOffset={sideOffset} align={align} className={cn(menuSurface, 'origin-[var(--radix-dropdown-menu-content-transform-origin)]', className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

/** Menu items highlight in the accent colour, exactly like native macOS menus. */
const menuItem =
  "relative flex cursor-default items-center gap-2 rounded-[5px] px-2 py-[5px] text-[13px] outline-none select-none data-[highlighted]:bg-primary data-[highlighted]:text-primary-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&_svg:not([class*='size-'])]:size-[15px] [&_svg]:text-muted-foreground data-[highlighted]:[&_svg]:text-primary-foreground";

export function DropdownMenuItem({ className, inset, ...props }: React.ComponentProps<typeof MenuPrimitive.Item> & { inset?: boolean }) {
  return <MenuPrimitive.Item className={cn(menuItem, inset && 'pl-7', className)} {...props} />;
}

export function DropdownMenuSubTrigger({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.SubTrigger>) {
  return <MenuPrimitive.SubTrigger className={cn(menuItem, 'data-[state=open]:bg-foreground/[0.08]', className)} {...props} />;
}

export function DropdownMenuSubContent({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.SubContent>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent className={cn(menuSurface, className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label className={cn('px-2 py-1 text-[11.5px] font-medium text-muted-foreground', className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn('mx-2 my-[5px] h-px bg-foreground/10', className)} {...props} />;
}

export function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return <span className={cn('ml-auto pl-4 text-[12px] tracking-wide opacity-55', className)} {...props} />;
}

// ---------------------------------------------------------------- Select (pop-up button)

export const Select = SelectPrimitive.Root;
export const SelectGroup = SelectPrimitive.Group;
export const SelectValue = SelectPrimitive.Value;

export function SelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        'flex h-8 w-full items-center justify-between gap-2 rounded-[7px] bg-card px-2.5 text-[13px] whitespace-nowrap shadow-[0_0_0_0.5px_rgb(0_0_0/0.16),0_0.5px_1.5px_rgb(0_0_0/0.1)] transition-shadow outline-none focus-visible:ring-[3.5px] focus-visible:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-muted-foreground aria-invalid:ring-[3px] aria-invalid:ring-destructive/25 dark:bg-[#3a3a3e] dark:shadow-[0_0_0_0.5px_rgb(255_255_255/0.14),0_1px_2px_rgb(0_0_0/0.4)] [&>span]:truncate',
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <span className="-mr-1 flex size-[18px] items-center justify-center rounded-[5px] bg-primary text-primary-foreground shadow-[inset_0_0.5px_0_rgb(255_255_255/0.3)]">
          <ChevronsUpDown className="size-3" strokeWidth={2.5} />
        </span>
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({ className, children, position = 'popper', ...props }: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        className={cn(
          'material-thick material-edge relative z-50 max-h-80 min-w-[8rem] origin-[var(--radix-select-content-transform-origin)] overflow-hidden rounded-[10px] text-popover-foreground data-[state=open]:animate-materialize-in data-[state=closed]:animate-materialize-out',
          position === 'popper' && 'w-full min-w-[var(--radix-select-trigger-width)] data-[side=bottom]:translate-y-1',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="p-[5px]">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'relative flex w-full cursor-default items-center rounded-[5px] py-[5px] pr-2 pl-7 text-[13px] outline-none select-none data-[highlighted]:bg-primary data-[highlighted]:text-primary-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
        className,
      )}
      {...props}
    >
      <span className="absolute left-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-3.5" strokeWidth={3} />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}
