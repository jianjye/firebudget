# Frontend UI/UX Design Guidelines - FireBudget

## Design Language

FireBudget is a desktop-first financial workbench. Keep screens dense, calm, and scannable. The app should feel closer to a native finance tool than a marketing site.

Core principles:

1. Prioritize readable financial data over decorative composition.
2. Use restrained contrast, compact spacing, and predictable controls.
3. Keep brand color as an accent, not a full-screen wash.
4. Prefer existing components in `desktop/src/components/ui` before adding primitives.

## Color System

FireBudget uses Tailwind CSS's curated color palettes directly. Do not use shadcn semantic color tokens or custom palette aliases for app colors.

Do not use:

```tsx
className="bg-background text-foreground border-border"
className="bg-card text-muted-foreground"
className="bg-brand-700 text-success-400"
className="bg-neutral-850 border-neutral-750"
```

Use Tailwind palette utilities directly:

```tsx
className="bg-slate-950 text-slate-100 border-slate-700"
className="bg-slate-900 text-slate-400"
className="bg-purple-700 text-white"
className="text-emerald-400"
```

### Palette Mapping

| Palette | Usage |
|---------|-------|
| `slate-*` | App background, surfaces, borders, tables, text hierarchy |
| `purple-*` | Primary actions, selected states, focus rings, core brand accents |
| `pink-*` | Secondary brand accent and logo gradients |
| `emerald-*` | Positive values, income, success states |
| `red-*` | Negative values, errors, destructive actions |
| `amber-*` | Warnings, pending states, loan-draw indicators |
| `sky-*` | Informational states and secondary analytic accents |
| `teal-*`, `yellow-*`, `cyan-*` | Specialized transfer-type icons |

### Common Utilities

```tsx
// Surfaces
className="bg-slate-950" // page background
className="bg-slate-900" // elevated surface
className="bg-slate-800" // active/strong surface

// Text
className="text-slate-100" // primary
className="text-slate-300" // secondary readable
className="text-slate-400" // muted labels
className="text-slate-500" // low-emphasis metadata

// Borders and focus
className="border-slate-700"
className="focus-visible:ring-purple-600"

// Primary action
className="bg-purple-700 text-white hover:bg-purple-600"

// High-emphasis brand accent
className="bg-gradient-to-r from-purple-700 to-pink-700"
```

### Financial Colors

Use `<FinancialValueDisplay>` for monetary values that need sign-based coloring. Its color output should stay on Tailwind palettes:

```tsx
text-emerald-400 // positive/income/good
text-red-400     // negative/expense/bad
text-slate-400   // zero or neutral
```

Transfer type icons:

| Use Case | Tailwind Color |
|----------|----------------|
| Standard CASH/CREDIT transfers | `text-purple-400` |
| Loan payments | `text-emerald-400` |
| Loan draws | `text-amber-400` |
| Loan-to-loan transfers | `text-sky-400` |
| Tracking deposits | `text-teal-400` |
| Tracking withdrawals | `text-yellow-400` |
| Tracking-to-tracking transfers | `text-cyan-500` |

### Color Rules

1. Use Tailwind palette classes directly.
2. Do not introduce shadcn color tokens, HSL wrappers, or custom `@theme` color aliases.
3. Prefer concrete shade changes over opacity modifiers for selected, hover, warning, and status states.
4. Do not use slash-opacity color utilities like `bg-purple-700/10`, `border-red-500/20`, or `text-slate-400/50` for ordinary UI states. Pick the closest solid Tailwind shade instead.
5. Dense financial tables may use slate slash-opacity utilities for row striping and low-emphasis dividers when adjacent solid Tailwind dark shades create excessive contrast. Keep this exception local to table structure, and do not use it for brand accents, buttons, badges, status colors, or semantic financial values.
6. Use opacity only for true transparency behavior, such as disabled states, modal/loading overlays, shadows, chart rendering, or visibility transitions.
7. Helper classes in `desktop/src/index.css` may exist for repeated layout patterns, but their colors must be expressed with Tailwind palette utilities.

## Typography

FireBudget uses:

- Outfit for headings and display labels.
- DM Sans for body and UI text.
- JetBrains Mono for monetary and tabular values.

Keep compact surfaces modestly sized. Do not use hero-scale type inside cards, dialogs, sidebars, tables, or toolbars.

## Components

Use existing primitives from `desktop/src/components/ui` first.

Buttons:

- Primary: `bg-purple-700 text-white hover:bg-purple-600`
- Destructive: `bg-red-700 text-white hover:bg-red-600` (use `<Button variant="destructive">`; don't restyle it per dialog)
- Secondary or outline: slate surfaces and slate borders
- Icon buttons: use lucide-react icons and tooltips when the action is not obvious

Tables:

- Keep rows compact and stable.
- Use slate backgrounds for hover/selected states.
- Dense budget and transaction tables may use slate opacity backgrounds for subtle row striping when solid `slate-800`, `slate-900`, and `slate-950` steps feel too contrasty.
- Use color only for semantic financial status, transfer types, or selected action states.

Dialogs and popovers:

- Use `bg-slate-900` or `bg-slate-800` with `border-slate-700`.
- Do not rely on shadcn `bg-popover`, `text-popover-foreground`, or similar tokens.

## Validation

For visual UI changes, run:

```bash
cd desktop
npm run typecheck
npm run build
npm run dev:codex-web
```

Inspect the affected route in Browser and address Browser annotations before calling visual work complete.
