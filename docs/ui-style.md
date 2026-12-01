# UI style

Talkie's UI follows a neutral, shadcn-style system modelled on cal.com's coss ui. Keep new screens consistent with it.

## Foundations

- **Type:** Cal Sans (variable, bundled in `apps/web/src/assets/fonts`, SIL OFL) for everything; Geist Mono for code, tokens, slugs and ids. Page titles 18px semibold with -0.025em tracking; body 14px.
- **Colour:** no brand accent. Tokens are CSS variables in `apps/web/src/index.css` (`--background`, `--foreground`, `--muted-foreground`, `--border`, `--accent`, `--sidebar`, and so on) exposed to Tailwind as `bg-background`, `text-muted-foreground`, etc. Never hard-code greys.
- **Status colours** only as soft badges: success (emerald), warning (amber), destructive (red), info (blue), each at 12% background with the matching `*-foreground` text.
- **Theme:** dark by default, light available from the header or user menu; stored in `localStorage` under `talkie-theme` and applied before first paint.
- **Radius:** `--radius` is 0.625rem. Buttons and inputs `rounded-lg`, cards and tables `rounded-xl`, badges `rounded-sm`.

## Layout

- `AppShell`: sidebar (`bg-sidebar`, 240px) with grouped navigation (small muted group labels), the current project's section when inside one, and the user menu at the bottom. Main content is an inset panel (`bg-background`, `rounded-xl`, border) on desktop; the sidebar becomes a drawer on small screens.
- Every screen renders `<Page title crumbs description actions>`: a 56px header row with the sidebar toggle, breadcrumb title, actions (primary button first) and the theme toggle, then an optional muted description.

## Components (`apps/web/src/components/ui.tsx`)

- `Button` variants: `primary` (inverted, inset highlight), `outline` (default), `ghost`, `destructive`; sizes `sm` (28px), `md` (32px), `icon`.
- `Input`, `Textarea`, `Select` are 32px with a 3px focus ring. Wrap them in `Field` for label and hint.
- Lists of things are tables (`Table`, `Th`, `Tr`, `Td`) inside a bordered `rounded-xl` container: muted header text, 10px cell padding, row hover tint, primary text plus a muted second line in the first column.
- `Card` for forms and grouped settings (`flush` for edge-to-edge tables and lists), `EmptyState` for empty lists, `Badge`, `Code`, `CodeBlock`, `CopyButton`, `ConfirmButton` (two-click destructive actions), `Menu`.
- Icons from `lucide-react` at 16px. The Talkie mark (`components/Logo.tsx`) uses the same 1.75 stroke so it sits naturally beside them.
