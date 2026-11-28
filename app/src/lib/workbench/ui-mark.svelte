<script lang="ts">
  let { check = false }: { check?: boolean } = $props();
</script>
<svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
  {#if check}<path d="m4 10 4 4 8-8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
  {:else}<path d="m10 3 7 7-7 7-7-7Z" fill="currentColor" />{/if}
</svg>
<style>svg { display: block; width: 1em; height: 1em; flex-shrink: 0; }</style>
