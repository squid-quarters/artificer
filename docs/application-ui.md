# Application UI implementation

This describes the workbench at `/` and the separate read-only sketch at
`/inspector`. The shared application styles live in
[`app.css`](../app/src/app.css); route styles retain their own panel composition.
It records current source behavior, not a production accessibility certification
or a new card-template policy.

## Shared roles and controls

The application uses the platform system sans-serif stack. Its shared text roles
are `--text-xs` (0.75rem), `--text-sm` (0.8125rem), `--text-body` (0.875rem) and
`--text-heading` (1.125rem). Help text, proposal metadata, comparisons and status
labels use these roles; route-specific headings retain explicit sizes. Revision
and template values use tabular numerals where declared.

| Role | Token and value |
| --- | --- |
| Main and secondary text | `--ink: #292d25`; `--ink-secondary: #62665a` |
| Panels and secondary surfaces | `--panel: #fafbf7`; `--surface: #eef0e8` |
| Card canvas | `--canvas: #e9ece3` |
| Separators and control boundaries | `--line: #dce0d3`; `--control-border: #7b856f` |
| Input surface | `--field: #ffffff` |
| Primary action and selection | `--accent: #38572c`; `--accent-hover: #29471f`; `--accent-soft: #eaf0df` |
| Failure | `--danger: #882e24`; `--danger-soft: #faeee9`; `--danger-line: #e5c6bc` |
| Warning and unsubmitted draft | `--warning: #77501f`; `--warning-soft: #f4efe3` |
| Keyboard focus | `--focus: #486d32` |

Shared controls have a 6px radius. Buttons declare minimum heights of 36px,
32px for the small variant and 40px for primary actions. Inputs, textareas and
selects declare a 40px minimum height. Coarse-pointer styles raise buttons,
summary controls and fields to a 44px minimum; fields then use 1rem text.
The art-variant select uses a CSS chevron and removes platform field appearance
so WebKit honors the target size; it retains the native select element and picker.

Buttons have separate hover, active and disabled treatments. Fields use the
secondary-text token for opaque placeholder text and the accent for the caret.
The project input has a `:user-invalid` border state. Visible keyboard focus uses
a 3px outline with a 3px offset. Links have offset underlines, and text selection
uses an explicit pale-green background with the main text color.

Button feedback transitions only color, background color and border color over
160ms. There is no spatial entrance animation. The reduced-motion rule sets
scroll behavior to `auto`.

The shared [UI mark](../app/src/lib/workbench/ui-mark.svelte) draws decorative
diamond and acceptance-check shapes as nonfocusable, hidden-from-accessibility
SVGs. Text supplies their meaning.

## Workspace, review and feedback

The workbench separates project/proposal context, a fixed-size card canvas and
an edit/review inspector. The header distinguishes an unopened workspace from an
opened project. In a browser without the desktop bridge, project controls are
disabled and a link leads to the read-only inspector.

The editor identifies whether its draft matches the saved card and explains
that unsubmitted drafts stay in the current window. Preview creates a proposal;
acceptance remains a separate action. Template constraints use a disclosure
control, closed initially. Before/after text regions preserve whitespace and
wrap long content; they scroll independently when needed.

The card canvas, comparison text regions and workbench layout-check panel are
named keyboard-focusable regions. Their shared
[scroll handler](../app/src/lib/workbench/scroll-region.ts) handles unmodified
arrow, page, Home and End keys on the region itself, preserving child controls
and ancestor scrolling at boundaries. Errors use alerts; notices and validation
status use status/live-region semantics. A fresh preview focuses the review
heading, and acceptance focuses the canvas heading.

The separate inspector retains six in-memory scenarios, explicit read-only
scope, local measurement status, region selection and sibling highlight
overlays. Its fixture-byte identity and measured example identity remain
separately labelled. See its [authority boundary](inspector-prototype.md).

## Responsive composition

The shared header wraps instead of imposing a fixed height. The workbench uses
three columns at larger widths, moves its inspector below the project/canvas
columns at 980px and below, and stacks panes at 560px and below. Recent acceptance
remains available in the narrow layout. The read-only sketch moves its inspector
below at 1050px and stacks at 650px, with scenario controls in two columns.

Cards retain their logical dimensions inside scrollable canvases. Comparison
places cards side by side; it does not shrink or transform them to fit a narrow
viewport. Long paths, proposal IDs and template values wrap in their containing
panels. The header hides its secondary application-kind label on narrow screens.

## Card and acceptance boundary

Application text roles, control styling and decorative marks do not redefine
[`DenseCard`](../app/src/lib/dense-card.svelte). Its Crimson Text faces, declared
font sizes, title/body boxes, shared symbol placement and logical dimensions
remain governed by the project template and actual rendered measurement.

Styling and status labels do not grant acceptance authority. The editor requires
a fresh recorded passing report for the exact proposal, project and revision;
MCP proposals remain pending until accepted there. The read-only inspector
registers no acceptance proof. Footer fit, print/export, production widow policy
and native interaction parity remain outside this refinement. See
[first-slice boundaries](first-slice.md) and the
[native test process](native-testing.md).
