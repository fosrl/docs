import { cva, type VariantProps } from 'class-variance-authority';

/**
 * Same buttons as pangolin.net (landing-v5 `components/ui/button.tsx`), which ports
 * them from the Pangolin dashboard with flat fills.
 */
export const buttonVariants = cva(
  'cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-white hover:bg-brand-dark',
        /* bordered, no shadow; for secondary controls */
        flat: 'border border-border bg-background text-foreground hover:border-faint/60 hover:bg-soft transition-[border-color,background-color]',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
      },
      size: {
        default: 'h-9 rounded-lg px-4',
        sm: 'h-8 rounded-lg px-3',
        lg: 'h-11 rounded-lg px-6',
        icon: 'size-9 rounded-lg',
        'icon-sm': 'size-8 rounded-lg',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export type ButtonProps = VariantProps<typeof buttonVariants>;
