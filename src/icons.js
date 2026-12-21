const paths = {
  jump: 'M5 10l7-7 7 7M12 3v14M5 21h14',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  sunset: 'M2 17h20M5 21h14M6 17a6 6 0 1 1 12 0M12 2v5m-3-3 3 3 3-3M3 9l2 2m14 0 2-2',
  walk: 'M15 4a1.7 1.7 0 1 1-3.4 0A1.7 1.7 0 0 1 15 4ZM5 13l2-4 5-1.5 3 4 4 1M12 8l-2 6 4 3 1.5 5M10 14l-2 4-4 3',
  table: 'M3 4h18v16H3zM3 9h18M3 14.5h18M10 9v11',
  slash: 'M5 19 19 5',
  check: 'm4 12 5 5L20 6',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.3',
  pause: 'M6 4h3v16H6zM15 4h3v16h-3z',
  play: 'M6 4v16l14-8z',
  restart: 'M3 4v6h6M3 10a9 9 0 1 1 2 8',
  down: 'm6 9 6 6 6-6',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink: 'M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  undo: 'm8 4-5 5 5 5M3 9h12a5 5 0 0 1 0 10h-4',
  close: 'M5 5l14 14M19 5 5 19',
}

export function icon(element, name) {
  const fill = ['play', 'pause'].includes(name) ? 'currentColor' : 'none'
  element.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
}

for (const element of document.querySelectorAll('[data-icon]')) icon(element, element.dataset.icon)
