# Pending decisions and design handoff

Recovery and the first-slice architecture have been discussed and approved.
The clean single-card implementation is recorded in `first-slice.md`. Broad
redesign and unresolved production constraints still need
direction; those choices are not implied by the neutral fixture.

1. **Bootstrap — resolved:** owner approved the reviewed documentation-only
   public baseline; published commit 370ca99. Subsequent integration uses PRs.
2. **Application direction — selected:** desktop/local-first Tauri; browser
   later if viable. Compatible stable Svelte/SvelteKit/Tauri upgrades are
   authorized. Portable JSON/owned-assets, actual rendered measurement, shared constraint
   registry, scoped Rust persistence and local stdio MCP/undo are approved.
3. **First workflow — selected:** dense TCG/LCG cards. Real acceptance cards
   and exact frames still need selection.
4. **Constraint authority:** which violations reject writes/exports, which warn,
   and which allow named human-approved exceptions? Define widow and fit policy.
5. **Print profile:** physical trim, bleed/safe area, DPI, units, raster/PDF,
   color and printer specifications? Existing pixel/DPI notes are inconsistent.
6. **Tracker — selected 29 November 2026:** use this repository's
   [GitHub Issues](https://github.com/squid-quarters/artificer/issues) for live work.
   The [backlog index](backlog.md) links registered follow-ups. Preserve dated
   recovery evidence and external historical records; do not maintain a second
   execution graph.
7. **MCP scope — initial selection:** local stdio, one explicitly selected root,
   constrained pending proposals and editor acceptance. Broader libraries,
   preview/export tools and override authority remain open. No network service
   or credentials are implied.
8. **Publication/license:** documentation-only public scope is approved;
   decide its license. Clean source with original neutral fixtures is approved through reviewed PRs.
   Original prototype/sample publication and project licensing remain separate.
9. **Design direction — selected:** A card workbench plus C proposal-review
   treatment is approved and implemented within single-card scope. Card frame
   aesthetics and broader workflow remain separate; see `workbench.md`.

## Design research inputs — not product decisions

See [the sourced research handoff](design-research.md) for verified references
supplied by the parallel researcher. Open Design's exact project identity remains
an assumption pending confirmation. Use research after the first fixture,
constraint policy and publication scope are confirmed. The recovered Impeccable references are historical context; its bundled skill
is excluded. The neutral fixture does not settle the comprehensive design brief.


10. **Title slice — approved:** editable titles on the neutral template through
    the existing human/MCP proposal, measured review, acceptance and undo path.
    Overflow rejects acceptance; no automatic shrinking or rewriting. Bounds and
    typography are explicit fixture fields. Legacy compatibility is retained;
    footer/body policy, print, assets and multiple-card scope remain unchanged.


11. **Read-only inspector sketch — approved:** a local interactive prototype
    within the established A+C workbench, using existing neutral fixtures,
    declared constraints and local DOM evidence. Region selection/highlighting
    and comparison do not edit cards or register acceptance proofs. Integration
    into the editor, arbitrary template design, publication and deployment are
    separate steps. See [prototype boundary](inspector-prototype.md).
