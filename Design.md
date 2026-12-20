---
version: alpha
name: Cloudscape
description: The Shift UI follows the Cloudscape Design System (cloudscape.design) — a design system for dense, productive, data-heavy web applications. Almost everything is white and neutral grey; one blue marks what acts; status colours say how a resource is doing. A 4px grid sets every distance, Open Sans carries seven type styles, borders and fills (not shadows) separate content, and shadows are kept for what overlaps. Two density modes (comfortable by default, compact for data views) and two visual modes (light, dark) are first-class. Sources — Foundation, Patterns and Components on cloudscape.design; token values from @cloudscape-design/design-tokens (visual refresh).

colors:
  # Brand and action
  primary: "#006ce0"
  primary-hover: "#002b66"
  primary-dark-mode: "#42b4ff"
  on-primary: "#ffffff"
  primary-tint: "#f0fbff"
  primary-tint-active: "#d1f1ff"
  # Surfaces
  canvas: "#ffffff"
  page: "#ffffff"
  page-toolbar: "#ffffff"
  cell-shaded: "#f6f6f9"
  hover-row: "#f3f3f7"
  disabled-fill: "#ebebf0"
  # Text
  ink: "#0f141a"
  ink-secondary: "#424650"
  ink-meta: "#656871"
  ink-disabled: "#8c8c94"
  ink-inverse: "#f9f9fa"
  # Rules
  divider: "#c6c6cd"
  divider-secondary: "#ebebf0"
  border-control: "#8c8c94"
  border-popover: "#b4b4bb"
  # Status
  success: "#00802f"
  success-fill: "#effff1"
  error: "#db0000"
  error-fill: "#fff5f5"
  warning: "#855900"
  warning-fill: "#fffef0"
  info: "#006ce0"
  info-fill: "#f0fbff"
  warning-banner: "#ffe347"
  # Dark mode
  dark-canvas: "#161d26"
  dark-raised: "#1b232d"
  dark-sunken: "#131920"
  dark-ink: "#ebebf0"
  dark-ink-body: "#c6c6cd"
  dark-ink-meta: "#a4a4ad"
  dark-divider: "#424650"
  dark-border-control: "#656871"

typography:
  display-l:
    fontFamily: Open Sans
    fontSize: 42px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: 0
  heading-xl:
    fontFamily: Open Sans
    fontSize: 24px
    fontWeight: 700
    lineHeight: 30px
    letterSpacing: 0
  heading-l:
    fontFamily: Open Sans
    fontSize: 20px
    fontWeight: 700
    lineHeight: 24px
    letterSpacing: 0
  heading-m:
    fontFamily: Open Sans
    fontSize: 18px
    fontWeight: 700
    lineHeight: 22px
    letterSpacing: 0
  heading-s:
    fontFamily: Open Sans
    fontSize: 16px
    fontWeight: 700
    lineHeight: 20px
    letterSpacing: 0
  heading-xs:
    fontFamily: Open Sans
    fontSize: 14px
    fontWeight: 700
    lineHeight: 18px
    letterSpacing: 0
  body-m:
    fontFamily: Open Sans
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0
  body-s:
    fontFamily: Open Sans
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0
  button:
    fontFamily: Open Sans
    fontSize: 14px
    fontWeight: 700
    lineHeight: 20px
    letterSpacing: 0
  code:
    fontFamily: Monaco, Menlo, Consolas, Courier Prime, Courier, monospace
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0

rounded:
  none: 0px
  badge: 4px
  inline-token: 4px
  focus-ring: 4px
  input: 8px
  item: 8px
  dropdown: 8px
  popover: 8px
  token: 8px
  tiles: 8px
  alert: 12px
  flashbar: 12px
  dropzone: 12px
  container: 16px
  card: 16px
  button: 20px

spacing:
  xxxs: 2px
  xxs: 4px
  xs: 8px
  s: 12px
  m: 16px
  l: 20px
  xl: 24px
  xxl: 32px
  xxxl: 40px

motion:
  responsive: { duration: 115ms, easing: "cubic-bezier(0, 0, 0, 1)" }
  expressive: { duration: 165ms, easing: "cubic-bezier(0.84, 0, 0.16, 1)" }
  complex: { duration: 250ms, easing: "cubic-bezier(0, 0, 0, 1)" }

components:
  top-navigation:
    backgroundColor: "#ffffff"
    textColor: "{colors.ink}"
    height: 56
    # dark mode: backgroundColor #0f141a, textColor ink-inverse
  side-navigation:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body-m}"
    width: 280
  container:
    backgroundColor: "{colors.canvas}"
    rounded: "{rounded.container}"
    padding: 20px
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: 4px 20px
  button-normal:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.primary}"
    typography: "{typography.button}"
    rounded: "{rounded.button}"
    padding: 4px 20px
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body-m}"
    rounded: "{rounded.input}"
    height: 32
  table:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    typography: "{typography.body-m}"
  alert:
    rounded: "{rounded.alert}"
  badge:
    rounded: "{rounded.badge}"
---

# Cloudscape — design system of the Shift UI

This document is the design source of truth for every Shift screen. It replaces
the earlier SAP-derived Design.md. Where code and this file disagree, this file
wins and the code is fixed. It is distilled from three parts of
[cloudscape.design](https://cloudscape.design/): **Foundation** (colours,
typography, spacing, layout, density, motion, modes, accessibility),
**Components** (how each control looks and behaves) and **Patterns** (how
components combine to solve a recurring task). Pages on that site are the
authority for details this file only summarises.

> Cloudscape ships as React components. Shift is an Angular app, so the system is
> applied as **tokens and rules**: `ui/src/styles.css` maps the Cloudscape
> tokens onto the Tailwind utilities every page already uses (see *Mapping to
> this project*). No Cloudscape component library is imported.

## Overview

Cloudscape is built for people who work in a product for hours: operators,
planners, administrators. That asks for **information density, predictability and
low visual noise**.

- **White and grey with one blue.** Most of the interface is white surfaces and
  neutral greys, so colour carries meaning. Blue means *you can act here*
  (primary button, links, selection, focus). Red, green, amber and blue-info mean
  *status*. Nothing else is coloured, apart from user data such as a shift's
  own colour.
- **Structure from borders and fills, depth only for overlap.** Containers,
  cards and tables are flat: a 1px border or a change of fill. Shadows exist only
  for things that sit above the page — popovers, dropdowns, modals, sticky
  headers and columns, drawer triggers.
- **A 4px grid.** Every padding, margin and size is a multiple of 4. A soft grid:
  distances come from line height and the spacing scale, not from a baseline.
- **Two densities.** *Comfortable* is the default; *compact* trims spacing for
  data-heavy views. Users choose, and the choice is stored.
- **Two modes.** Light first, dark second; both from the same tokens.
- **Predictable.** The same task looks the same everywhere: create, edit, delete,
  filter, empty, error and loading follow the patterns below.

## Colors

All values are Cloudscape visual-refresh design tokens. Use the token name in
styles, never a hard-coded value, so light and dark both work.

### Action and accent

| Role | Light | Dark | Where |
|---|---|---|---|
| Primary / accent | `#006ce0` | `#42b4ff` | primary button fill, links, selected control, focus ring, active tab |
| Hover / pressed | `#002b66` | `#75cfff` | hover and active of primary, links and normal buttons |
| Tint (hover fill) | `#f0fbff` | `#1b232d` | hover of normal and link buttons, selected item |
| Tint (active fill) | `#d1f1ff` | `#333843` | pressed normal/link button |
| Disabled | `#8c8c94` text, `#ebebf0` fill | `#8c8c94`, `#232b37` | disabled buttons |

Blue is for **the one primary action of a page**, secondary actions, links and
the accent of interactive elements. At most one primary button per page or
container header. Use blue sparingly: it loses its meaning when it is everywhere.

### Surfaces and rules

| Role | Light | Dark |
|---|---|---|
| Page, container, header, input, button-normal | `#ffffff` | `#161d26` |
| Raised (popover, dropdown) | `#ffffff` | `#1b232d` |
| Sunken (dropdown item hover) | `#f3f3f7` | `#131920` |
| Shaded cell, secondary band | `#f6f6f9` | `#1b232d` |
| Divider | `#c6c6cd` | `#424650` |
| Divider, secondary | `#ebebf0` | `#232b37` |
| Control border (input, select, checkbox) | `#8c8c94` | `#656871` |
| Popover / dropdown border | `#b4b4bb` | `#656871` |
| Side navigation edge | `#c6c6cd` | `#424650` |

The app-layout *toolbar* variant uses a slightly different page background to give
data-heavy pages depth; the standard layout keeps the page and container the same.

### Text

| Role | Light | Dark |
|---|---|---|
| Heading, body, label | `#0f141a` | `#ebebf0` / `#c6c6cd` |
| Secondary body, group label | `#424650` | `#c6c6cd` |
| Secondary / description / placeholder / counter | `#656871` | `#a4a4ad` |
| Disabled | `#b4b4bb` (inactive) / `#8c8c94` (button) | `#656871` |
| Link, accent | `#006ce0` | `#42b4ff` |
| Inverse (on dark fill) | `#f9f9fa` | `#f9f9fa` |

### Status

| Status | Text/icon (light · dark) | Border | Fill (light · dark) |
|---|---|---|---|
| Success | `#00802f` · `#2bb534` | same | `#effff1` · `#001401` |
| Error | `#db0000` · `#ff7a7a` | same | `#fff5f5` · `#1f0000` |
| Warning | `#855900` · `#fbd332` | same | `#fffef0` · `#191100` |
| Info | `#006ce0` · `#42b4ff` | same | `#f0fbff` · `#001129` |
| Inactive / pending | `#656871` · `#a4a4ad` | — | — |

Solid notification fills (flashbar): blue `#006ce0`, green `#00802f`, red
`#db0000`, grey `#424650`, yellow `#ffe347` (dark text). Status is encoded by
colour **and** an icon and a label — never colour alone.

### Data visualisation

Chart series use the Cloudscape categorical palette (`color-charts-*`), not the
brand blue; every colour has contrast-graded steps (300–1200). Do not use red and
green as the only difference between two series. Threshold lines use status
colours. See the *Data visualization colors* foundation page for the full ramp.

## Typography

**Open Sans** is the typeface (`Open Sans, Helvetica Neue, Roboto, Arial,
sans-serif`). Weights: 300 for large display, 400 body, 700 for emphasis,
headings and buttons. Monospace (`Monaco, Menlo, Consolas, Courier`) only for
code, IDs, IP/MAC addresses and tabular dynamic values. No letter-spacing.

| Style | Size / line | Weight | Tag | Use |
|---|---|---|---|---|
| Display large | 42 / 48 | 700 or 300 | — | home title, dashboard number highlights |
| Heading x-large | 24 / 30 | 700 | `h1` | page title |
| Heading large | 20 / 24 | 700 | `h2` | container title |
| Heading medium | 18 / 22 | 700 | `h3` | card section, key/value column title, help panel section |
| Heading small | 16 / 20 | 700 | `h4` | paragraph title |
| Heading x-small | 14 / 18 | 700 | `h5` | section within a paragraph |
| Body medium | 14 / 20 | 400 | `p` | body, table cells, controls |
| Body small | 12 / 16 | 400 | `small` | descriptions, constraint text, field errors, wizard step labels |
| Code | 12 / 16 | 400 | `code` | code and output |
| Preformatted | 14 / 20 | 400 | `pre` | code blocks |

Rules: one `h1` per page; headings follow importance, not looks; sentence case
everywhere except product names; nothing under 12px; lists are parallel and
punctuated consistently; no icons in page, section or sub-section headings.

## Layout and spacing

**4px grid, soft.** The spacing scale (use tokens; some are density-scaled):

| Token | px | Typical use |
|---|---|---|
| xxxs | 2 | container header ↔ description |
| xxs | 4 | form-field label ↔ control |
| xs | 8 | between buttons in an action stripe; icon ↔ label |
| s | 12 | popover vertical padding |
| m | 16 | page header ↔ content; vertical space inside a card |
| l | 20 | grid gutter; container horizontal padding; between form fields |
| xl | 24 | between tasks in a panel |
| xxl | 32 | indent of grouped options |
| xxxl | 40 | app-layout and split-panel content padding on large screens |

Proximity expresses relation: closer = related. Use larger steps for higher
hierarchy; use white space as an active design element.

**Application layout.** One app layout per product, 100% of width and height:
collapsible **side navigation** on the left, **breadcrumbs**, **flashbar**,
**main content**, collapsible **tools/help panel** on the right. The *toolbar*
app layout suits productivity tools with dense, interactive content (Shift's
case); the standard layout suits browsing and documentation. Page content uses
**containers** in a 12-column grid with a 20px gutter; use *column layout*,
*grid* and *space between* instead of ad-hoc margins.

**Responsive.** Breakpoints at 465, 620, 688, 912, 1082, 1397px
(xxs…xl). Navigation and tools collapse into drawers on small screens; tables
scroll horizontally inside their container; touch targets are at least 44px on
touch devices. Content reflows, it is never cut off or scaled.

**Bidirectional.** Use logical properties (start/end) so right-to-left works.

## Content density

Two modes, applied to the whole app at once and never mixed.

| | Comfortable (default) | Compact |
|---|---|---|
| Purpose | readability, mixed and touch use | data-intensive views |
| Input height | 32px | 28px |
| Button padding (v/h) | 4 / 20px | 2 / 16px |
| Scaled spacing xxs · xs · s · m · l · xl · xxl · xxxl | 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 | 2 · 4 · 8 · 12 · 16 · 20 · 24 · 32 |
| Card padding (v/h) | 16 / 20px | 12 / 20px |
| Side-nav item height | 28px | 24px |

Compact is **not** fully applied to informational components (help panel, alert,
flashbar, validation messages) or to targets with little room (select, multiselect,
autosuggest and date-picker dropdowns, charts). Comfortable is always the default;
users can always switch (see *Density settings*); the choice is stored per user.

## Elevation, borders and fills

**Flat and robust.** Surfaces do not carry shadows.

- **Shadow** is for what overlaps or is fixed: popover, dropdown, modal, sticky
  flashbar, sticky table header and first/last column, split panel at the bottom,
  drawer triggers and drag states. Value: `0 4px 20px 1px rgba(0, 7, 22, 0.10)`
  (light), a darker equivalent in dark mode. An **inner shadow** marks overflow and
  fixed headers/columns. A transient overlay also gets a 2px border.
- **Borders.** 1px separates layout elements (containers, cards, panels, dividers,
  table rows); 2px marks interactive or emphasised objects (buttons, tokens,
  selected card, popover, alert). Dividers are used sparingly and consistently:
  expandable sections, column layouts, table columns, container/modal footers,
  navigation headers, tab headers.
- **Fills.** Dark solid fill + white text for what matters most (primary button,
  flash, badge, selected checkbox/toggle/radio). Light fill + matching darker
  border for emphasised content (alert, selected card/tile/row, token). Most
  elements are outline only.
- **Radius** (smaller elements nested in others are rounded):

| Element | Radius |
|---|---|
| Badge, inline token, focus ring | 4px |
| Input, select, textarea, dropdown, popover, token, tiles, item | 8px |
| Alert, flashbar, dropzone | 12px |
| Container, card | 16px |
| Button | 20px |
| Avatar, dot, switch knob | full circle |

- **States.** Focus: 2px accent outline (offset 2px; inputs use the accent border).
  Selected: accent border and tint fill. Hover: tint fill, never a shadow.
  Error: error border (field also gets an 8px inline-start bar). Disabled:
  `#8c8c94` on `#ebebf0`. Read-only: no border change, grey value. Always provide a
  text reason for a disabled action where it is not obvious.

## Iconography

16px line icons on a 4px grid, 2px stroke; sizes: normal 16, medium 20, big 32,
large 48. Colour follows the surrounding component and state. Always pair status
icons with a label; no icons in headings; do not combine icons into compound
objects. Custom icons are 16×16 SVG strokes without fixed width, height or colour.

## Motion

Purposeful, focused, unobtrusive. Three transforms: **scale** (modal reveals),
**fade** (dropdowns, popovers), **slide** (navigation, help and split panels from
the side they belong to). Durations: **115ms** responsive (dropdowns, popovers,
tooltips), **165ms** expressive (links, error icon shake), **250ms** complex.
Easings: responsive `cubic-bezier(0,0,0,1)`, sticky `cubic-bezier(1,0,.83,1)`,
expressive `cubic-bezier(.84,0,.16,1)`. Honour `prefers-reduced-motion`: durations
become zero.

## Visual modes and visual context

- **Light** is the default and the first build; **dark** follows from the same
  tokens (page `#161d26`, accent `#42b4ff`, text `#ebebf0`). Offer a toggle; keep
  the whole app in one mode. Images need dark variants; SVGs use tokens.
- **Visual context** adapts components inside special areas: the top navigation
  (white in light mode, dark grey `#0f141a` in dark mode), a dark page header, flashbar and alert fills,
  and the toolbar layout's page background. Components placed there keep 4.5:1
  contrast.

## Accessibility

WCAG 2.1 AA minimum. Text and icons ≥ 4.5:1 (large text, non-text UI ≥ 3:1) in both
modes. Every interactive control is reachable and operable by keyboard with a
visible focus ring; focus order follows reading order; dialogs trap focus and
return it on close; focus moves deliberately after content changes (new page, closed
modal, deleted row). Provide accessible names for icon-only buttons, live regions
for asynchronous results and errors, and never rely on colour alone. Respect
reduced motion, text resize to 200% and reflow at 320px.

## Components

How the components Shift uses are drawn (full catalogue: cloudscape.design/components).

- **Button.** Four variants, all 20px-radius and bold 14px: **primary** (blue fill,
  white text; one per page/container), **normal** (white, 2px blue border, blue
  text), **link** (no border, blue text), **icon**/inline-icon. Disabled uses the
  grey pair. A loading button keeps its width and shows a spinner. Button groups sit
  in an *action stripe* with 8px gaps; the primary action goes last.
- **Container.** White, 1px border, 16px radius, 20px horizontal padding, header with
  a `h2` and an action area, description under it, footer optional with a divider.
- **Cards and tiles.** Card: container with 16px radius, 1px border; selected 2px
  accent border and tint. Tiles: 8px radius selectable options.
- **Form field.** Label (bold 14px), description (`#656871`, 12px), control, error
  (error colour with icon, 12px), constraint text. 20px between fields. Inputs: 32px
  high, 8px radius, `#8c8c94` border, focused accent border, error red border.
- **Table.** Header row bold, hairline row dividers, columns separated by a divider,
  sticky header, striped and shaded cells are optional, hover `#f3f3f7`, selected row
  tint. Header has title, counter ("Resources (12)"), description and actions;
  filter, preferences (density, columns) and pagination sit above and below.
- **Tabs.** 16px bold; active tab has accent text and a 4px bottom bar; used to split
  one object into views, not for navigation between pages.
- **Alert.** Inline, 12px radius, 2px border and light status fill, icon, optional
  header and action; one alert per concern. **Flashbar.** Page-level, solid fill,
  dismissible, stacked; for results of actions and long-running process status.
- **Modal.** Scales in over a dimmed page, 8px radius, header, body, footer with
  `Cancel` (link/normal) and the primary action; shadow allowed.
- **Popover / tooltip.** 8px radius, 2px border, shadow; reveal 115ms.
- **Badge** (4px radius, solid fill), **status indicator** (icon + text, status
  colour), **token** (8px radius, 2px border), **breadcrumbs**, **side navigation**
  (active link: accent text and an accent bar, items 28px), **top navigation**
  (white / dark `#0f141a`, 56px), **help panel** (right drawer), **progress bar**,
  **spinner**, **skeleton**, **steps/wizard**, **expandable section**, **toggle**,
  **segmented control** — all via tokens.

## Patterns

Reusable combinations of components that answer a task. Shift follows them for every
screen of the same kind.

### General

- **Actions.** *Global actions* (create, import) live in the page or container header;
  *in-context actions* apply to a selected row or an item and sit in that item's
  header or row. The primary action is blue; the rest are normal or link buttons;
  destructive actions never take the primary colour. Group more than three in a
  dropdown (*Actions*).
- **Empty states.** No data: heading ("No employees"), optional description, one
  **secondary** button with the next step ("Add employee"). Zero results after a
  filter: "No matches" with *Clear filter*. An absent value shows `-`.
- **Errors and validation.** Make messages actionable, written for people, never raw
  machine text. Field errors appear under the field (error icon + red text) on blur
  or submit; a page-level problem uses an alert in the form, an action failure uses a
  flashbar, a data-load failure uses an alert inside the empty area with *Retry*.
  Do not promise what the system does not do. Error summaries link to the field.
- **Loading and refreshing.** Skeleton or spinner while loading with a text label;
  keep existing data visible during a refresh; show *Last updated &lt;timestamp&gt;*
  after a manual refresh; progressive-loading and refresh errors are shown in place
  with a retry.
- **Disabled and read-only.** Disable an action until its precondition is met and
  say why in a tooltip or description; use read-only for visible values the user may
  not change.
- **Unsaved changes.** Leaving a form with edits opens a modal ("Discard changes?"
  with *Discard* and *Stay*); no prompt if nothing was entered.
- **Filtering.** Property filter or text filter above a collection; matches counter;
  *Clear filter*; filters persist per user when returning to a view; filter sets can
  be saved by name.
- **Selection.** Row selection with checkboxes (multi) or radios (single); bulk
  actions act on the selection and are disabled when it is empty.
- **Notifications and feedback.** Flashbar for outcomes of actions and process
  states; confirmation text names the resource ("Employee Anna created"); offer *Undo*
  when the action is reversible.
- **Timestamps.** Absolute for audit and history, relative ("5 minutes ago") with the
  absolute value in a tooltip for recent activity; include the time zone where it
  matters.
- **Density settings.** *Comfortable* / *compact* choice in an appearance modal
  reached from the last side-navigation link; stored for all pages.
- **Service navigation.** Side navigation lists the service's primary destinations
  with the current page marked; top navigation holds the service name, global search,
  settings and the user menu. Breadcrumbs show the path above the page title.
- **Dashboards.** Static or configurable grid of container items (charts, key
  values, status lists); each item has a header, content and an empty/error state;
  configurable boards use drag-and-drop with a keyboard alternative.
- **Help and onboarding.** Info links open a help panel with the explanation;
  first-run tutorials guide through tasks; hero header only on a home page.

### Resource management

- **View resources.** *Table view* is the default for collections (sort, filter,
  pagination or progressive loading, preferences, empty/error/loading states, bulk
  actions); *card view* when images or rich summaries matter; *split view* with a
  details panel; grouped and nested tables for hierarchies.
- **Create.** Breadcrumb ends with *Create &lt;resource&gt;*; page title starts with a
  verb; a single container for simple forms (**single page create**), steps for long
  ones (**multipage create**), a modal for a **sub-resource**. Keep the primary
  section short, offer good defaults ("one-click create"), validate inline, and end
  with *Cancel* and the primary *Create &lt;resource&gt;* in a sticky footer. Confirm in
  a flashbar and open the new resource.
- **Edit.** **Page edit** reuses the create form with *Save changes*; **inline edit**
  for single table cells (edit icon, input, save/cancel, error in place);
  **attribute editing** for a few fields on a details page.
- **Delete.** *One-click* for cheap, undoable items (with undo); *simple
  confirmation* modal for resources that are hard to recreate — title "Delete
  &lt;type&gt;", name the resource in bold, say it can't be undone, state the
  consequences in an info alert, buttons *Cancel* / *Delete*; *additional
  confirmation* (type the name or "confirm") for resources with wide impact.
- **Details.** A details page has a header with the name and page actions, a status
  summary, key/value containers, and tabs for related views; a *hub* page links to
  related resources.

## Mapping to this project

`ui/src/styles.css` carries the tokens; pages use only utilities and shared
components, never raw hex.

| Cloudscape | Utility / component |
|---|---|
| Primary `#006ce0` / hover `#002b66` | `brand-500` / `brand-600` (also `primary`, `primary-deep`) |
| Page, container | `bg-white` (dark `#161d26`) |
| Shaded / secondary band | `bg-chrome` (= `gray-50`), `bg-band` (= `gray-100`), `bg-band-blue` (= `brand-50`) |
| Text: heading/body → secondary → meta | `text-gray-900` → `text-gray-700` → `text-gray-500` |
| Divider / control border | `border-gray-300` / `border-gray-400`; hairline `ring-hairline` |
| Status | `success-*`, `error-*`, `warning-*`, `brand-*` (info) |
| Radius | `rounded-sm` 4px, `rounded-lg` 8px, `rounded-xl` 12px, `rounded-2xl` 16px; buttons `rounded-[20px]` via `app-button` |
| Type styles | `type-page-title`, `type-container-title`, `type-card-title`, `type-body`, `type-caption`, `type-label` |
| Density | `data-density="compact"` on `<html>` scales `--spacing`-based utilities |
| Overlay elevation | `shadow-overlay` only on dropdowns, popovers, modals, sticky headers |

## Do's and Don'ts

### Do
- Use white and neutral greys for structure, blue for what acts, status colours for status.
- Keep one primary button per page or container.
- Build from the 4px scale; use tokens for colour, spacing, radius and motion.
- Make comfortable the default; always offer compact.
- Show status with icon + label + colour.
- Follow the pattern for the task (create, edit, delete, empty, error, loading).
- Style both light and dark, and keep 4.5:1 contrast.
- Write in sentence case; start create titles with a verb; name resources in messages.

### Don't
- Don't put shadows on containers, cards, tables or buttons — only on overlapping elements.
- Don't use blue decoratively, or a second accent colour.
- Don't use colour as the only signal.
- Don't mix light and dark components, or comfortable and compact, in one app.
- Don't put icons in headings, or use text below 12px.
- Don't use more than one `h1`, or heading levels for looks.
- Don't show raw errors, or disable an action without saying why.
- Don't hard-code hex values, pixel spacing off the 4px grid, or letter-spacing.
